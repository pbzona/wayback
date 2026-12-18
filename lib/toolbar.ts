/**
 * The script Wayback injects into HTML documents it proxies. It draws a small
 * bar showing which deployment is on screen and lets you step to the previous
 * or next deployment while staying on the same path.
 *
 * It is served from the dated hostname itself (`/_wayback/toolbar.js`), so it is
 * same-origin with the page and needs no cross-site cookies. It lives in a
 * shadow root so the old site's CSS cannot restyle it.
 */

export const TOOLBAR_PATH = "/_wayback/toolbar.js";
export const CONTEXT_PATH = "/_wayback/context";

export const TOOLBAR_TAG = `<script src="${TOOLBAR_PATH}" defer data-wayback></script>`;

/** Grant only the injected elements and context request access under each policy. */
export function toolbarTag(headers: Headers, origin: string): string {
  if (!headers.has("content-security-policy") && !headers.has("content-security-policy-report-only")) {
    return TOOLBAR_TAG;
  }
  const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(18))));
  const script = origin + TOOLBAR_PATH;
  function amend(policy: string) {
    const directives = policy.split(";").map((part) => part.trim()).filter(Boolean);
    function sources(...names: string[]) {
      for (const name of names) {
        const index = directives.findIndex((d) => d.split(/\s+/, 1)[0].toLowerCase() === name);
        if (index !== -1) return { index, values: directives[index].split(/\s+/).slice(1) };
      }
    }
    for (const name of ["script-src-elem", "style-src-elem", "connect-src"]) {
      const current = sources(name);
      const rule = current ?? sources(name.replace("-elem", ""), "default-src");
      if (!rule) continue;
      const values = rule.values.filter((v) => v.toLowerCase() !== "'none'");
      let grant = origin + CONTEXT_PATH;
      if (name !== "connect-src") {
        // Introducing the first nonce disables unsafe-inline for the upstream page.
        const inline = values.includes("'unsafe-inline'") && !values.some((v) => /^'(nonce-|sha(256|384|512)-|strict-dynamic')/i.test(v));
        if (inline && name === "style-src-elem") continue;
        grant = inline ? script : `'nonce-${nonce}'`;
      }
      directives[current?.index ?? directives.length] = [name, ...values, grant].join(" ");
    }
    return directives.join("; ");
  }
  for (const header of ["content-security-policy", "content-security-policy-report-only"]) {
    const value = headers.get(header);
    if (value) headers.set(header, value.split(",").map(amend).join(", "));
  }
  // A page's <base> must never redirect a nonce-bearing script to another origin.
  return `<script src="${script}" nonce="${nonce}" defer data-wayback></script>`;
}

export type ToolbarContext = {
  project: string;
  host: string;
  /** Everything after the "when" label of the hostname the page is on. */
  tail: string;
  timeline: string;
  current: {
    key: string;
    sha?: string;
    message?: string;
    author?: string;
    commitUrl?: string;
    from?: number;
    to?: number | null;
    /** How the start time is known: recorded by a webhook, read from the deployment, or noticed late. */
    source?: "alias" | "webhook" | "observed";
  };
  /** `label` is the fixed address of that stretch of history. */
  prev: { label: string; key: string; from: number } | null;
  next: { label: string; key: string; from: number } | null;
};

export const TOOLBAR_SCRIPT = `(() => {
  if (window.top !== window.self || document.getElementById("wayback-toolbar")) return;
  if (sessionStorage.getItem("wayback-hidden") === "1") return;

  const nonce = document.currentScript?.nonce;
  const fmt = (t) => new Date(t).toISOString().slice(0, 16).replace("T", " ") + " UTC";
  const here = () => location.pathname + location.search + location.hash;

  // Same-origin credentials: when Wayback is team-only, this request needs the
  // visitor's Vercel sign-in cookie for this hostname. It is answered by Wayback
  // itself and never forwarded to the old deployment.
  fetch(location.origin + "${CONTEXT_PATH}", { credentials: "same-origin" })
    .then((r) => (r.ok ? r.json() : null))
    .then((ctx) => {
      if (!ctx) return;
      // By time, not by deployment: after a rollback one deployment has two stretches.
      const hrefFor = (n) => "https://" + (n.label || "dpl-" + n.key) + ctx.tail + here();

      const host = document.createElement("div");
      host.id = "wayback-toolbar";
      host.style.cssText = "position:fixed;left:0;right:0;bottom:0;z-index:2147483647;pointer-events:none";
      const root = host.attachShadow({ mode: "open" });

      const style = document.createElement("style");
      if (nonce) style.nonce = nonce;
      style.textContent = [
        ":host{all:initial}",
        ".bar{pointer-events:auto;margin:0 auto 12px;width:max-content;max-width:calc(100vw - 24px);display:flex;align-items:center;gap:10px;",
        "padding:6px 8px;border:1px solid #2e2e2e;border-radius:10px;background:rgba(10,10,10,.94);color:#ededed;",
        "font:12px/1.4 ui-monospace,'SF Mono',Menlo,monospace;box-shadow:0 8px 30px rgba(0,0,0,.45);backdrop-filter:blur(8px)}",
        ".tag{color:#ffb224;letter-spacing:.08em;text-transform:uppercase;padding:0 4px}",
        ".info{display:flex;flex-direction:column;min-width:0;padding:0 4px}",
        ".when{white-space:nowrap}",
        ".commit{color:#a1a1a1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:46vw}",
        "a,button{font:inherit;color:#ededed;background:#1a1a1a;border:1px solid #2e2e2e;border-radius:6px;padding:4px 9px;",
        "text-decoration:none;cursor:pointer;white-space:nowrap}",
        "a:hover,button:hover{background:#262626}",
        "a.off{opacity:.35;pointer-events:none}",
        "a.plain{background:none;border:0;color:#52a8ff;padding:4px}",
      ].join("");
      root.appendChild(style);

      const bar = document.createElement("div");
      bar.className = "bar";

      const el = (tag, cls, text) => {
        const n = document.createElement(tag);
        if (cls) n.className = cls;
        if (text !== undefined) n.textContent = text;
        return n;
      };
      const step = (label, target, title) => {
        const a = el("a", target ? "" : "off", label);
        if (target) {
          a.href = hrefFor(target);
          a.title = title + " (" + fmt(target.from) + ")";
        }
        return a;
      };

      const c = ctx.current;
      const range =
        c.from === undefined
          ? "never served production"
          : (c.source === "observed" ? "by " : "") + fmt(c.from) + " \\u2192 " + (c.to ? fmt(c.to) : "now");
      const commit = [c.sha ? c.sha.slice(0, 7) : c.key, c.message, c.author ? "by " + c.author : ""]
        .filter(Boolean)
        .join(" \\u00b7 ");

      const info = el("div", "info");
      const when = el("span", "when", range);
      if (c.source === "observed") {
        when.title = "Wayback noticed this change after it happened, so it began at or before this time.";
      }
      info.appendChild(when);
      const commitLine = el(c.commitUrl ? "a" : "span", c.commitUrl ? "commit plain" : "commit", commit);
      if (c.commitUrl) {
        commitLine.href = c.commitUrl;
        commitLine.target = "_blank";
        commitLine.rel = "noreferrer";
      }
      info.appendChild(commitLine);

      const prev = step("\\u2190 older", ctx.prev, "Previous deployment");
      const next = step("newer \\u2192", ctx.next, "Next deployment");
      const timeline = el("a", "plain", "timeline");
      timeline.href = ctx.timeline;
      const close = el("button", "", "\\u00d7");
      close.title = "Hide for this tab";
      close.addEventListener("click", () => {
        sessionStorage.setItem("wayback-hidden", "1");
        host.remove();
      });

      bar.append(el("span", "tag", "wayback"), prev, info, next, timeline, close);
      root.appendChild(bar);
      document.body.appendChild(host);

      // [ and ] step through deployments, unless the user is typing.
      document.addEventListener("keydown", (e) => {
        const t = e.target;
        if (e.metaKey || e.ctrlKey || e.altKey) return;
        if (t && (t.isContentEditable || /^(input|textarea|select)$/i.test(t.tagName))) return;
        if (e.key === "[" && ctx.prev) location.href = hrefFor(ctx.prev);
        if (e.key === "]" && ctx.next) location.href = hrefFor(ctx.next);
      });
    })
    .catch(() => {});
})();
`;
