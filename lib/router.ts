/**
 * The time-travel router. Given a request for a Wayback hostname, it decides
 * which deployment to send it to. It never copies or stores page content: a
 * deployment that no longer exists gets a tombstone, not an archive.
 *
 * Kept free of Next.js imports so it can be unit tested with plain Requests.
 */

import { intervals, resolve, type Interval, type Ledger } from "./ledger";
import { formatUtc, noticeResponse, type NoticeFact, type NoticeLink } from "./notice";
import type { Registry, TrackedProject } from "./store";
import { CONTEXT_PATH, TOOLBAR_PATH, TOOLBAR_SCRIPT, toolbarTag, type ToolbarContext } from "./toolbar";
import {
  isRelative,
  labelForInterval,
  looksLikeWaybackHost,
  parseWhen,
  splitWaybackHost,
  type When,
} from "./when";

export type RouteDeps = {
  getRegistry: () => Promise<Registry>;
  getLedger: (projectId: string) => Promise<Ledger>;
  fetch: typeof fetch;
  now: () => number;
  /** Public origin of the Wayback UI, for links. */
  uiOrigin: string;
};

export type RouteRequest = { method: string; url: string; headers: Headers };

export type RouteResult =
  /** Not a Wayback hostname: let the app handle it. */
  | { kind: "pass" }
  | { kind: "response"; response: Response }
  | {
      kind: "rewrite";
      url: string;
      /** The complete set of headers to send upstream. */
      requestHeaders: Headers;
      /** Extra headers to add to the response. */
      responseHeaders: Record<string, string>;
    };

const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** Headers that must never reach an old deployment unless writes are allowed. */
const CREDENTIAL_HEADERS = ["cookie", "authorization"];

/** Headers that describe the hop to Wayback, not the hop to the deployment. */
const HOP_HEADERS = ["host", "connection", "content-length", "transfer-encoding", "forwarded"];

/**
 * Platform headers added on the way in to Wayback. They can carry Wayback's own
 * credentials (its OIDC token, its bypass secret), so none are forwarded.
 */
const INTERNAL_PREFIXES = ["x-vercel-", "x-middleware-", "x-forwarded-", "x-real-ip"];

/** The only request headers sent when Wayback fetches a document itself. */
const DOCUMENT_HEADERS = ["accept", "accept-language", "user-agent"];

/** Headers a server-side fetch cannot send, or that only make sense for one connection. */
const FETCH_UNSAFE_HEADERS = ["accept-encoding", "expect", "keep-alive", "te", "trailer", "upgrade"];

/**
 * Static sub-resources. They are sent to the deployment as a plain rewrite,
 * which is the cheapest path and supports range requests. Anything else
 * (pages, fetch and XHR calls, frames, workers) is fetched by Wayback, so the
 * request carries only headers Wayback chose and the response can be edited.
 */
const PASSIVE_DESTINATIONS = new Set(["script", "style", "image", "font", "audio", "video", "track", "manifest"]);

/** Removes hop, platform and (unless writes are allowed) credential headers. */
function sanitizeHeaders(source: Headers, allowCredentials: boolean): Headers {
  const out = new Headers();
  source.forEach((value, name) => {
    const lower = name.toLowerCase();
    if (HOP_HEADERS.includes(lower)) return;
    if (INTERNAL_PREFIXES.some((prefix) => lower.startsWith(prefix))) return;
    if (!allowCredentials && CREDENTIAL_HEADERS.includes(lower)) return;
    out.append(name, value);
  });
  return out;
}

/**
 * The fixed hostname of one stretch of production history. Links between
 * deployments use this and never `dpl-<key>`: a deployment that was rolled back
 * to has two stretches, and its key alone cannot say which one is meant.
 */
const intervalHost = (it: { from: number; to: number | null }, tail: string) =>
  `${labelForInterval(it.from, it.to)}${tail}`;

function commitUrl(dep: { repoUrl?: string; sha?: string }): string | undefined {
  return dep.repoUrl && dep.sha ? `${dep.repoUrl}/commit/${dep.sha}` : undefined;
}

/** The nearest interval in one direction whose deployment still exists. */
function surviving(list: Interval[], index: number, step: 1 | -1): Interval | undefined {
  for (let i = index + step; i >= 0 && i < list.length; i += step) {
    if (list[i].dep.deletedAt === undefined) return list[i];
  }
  return undefined;
}

function indexOfInterval(list: Interval[], depId: string, from: number | undefined): number {
  return list.findIndex((it) => it.dep.id === depId && it.from === from);
}

function describeWhen(when: When): string {
  switch (when.kind) {
    case "at":
      return formatUtc(when.t);
    case "dpl":
      return `deployment ${when.key}`;
    case "sha":
      return `commit ${when.prefix}`;
    case "latest":
      return "latest";
  }
}

export async function route(req: RouteRequest, deps: RouteDeps): Promise<RouteResult> {
  const hostHeader = req.headers.get("host") ?? req.headers.get("x-forwarded-host");
  // Most requests are for the Wayback UI itself. Let those through without
  // reading the registry.
  if (!looksLikeWaybackHost(hostHeader)) return { kind: "pass" };

  const registry = await deps.getRegistry();
  const split = splitWaybackHost(hostHeader, registry.hostDomain?.domain);
  if (!split) return { kind: "pass" };

  const url = new URL(req.url);
  const timelineFor = (name: string) => `${deps.uiOrigin}/p/${encodeURIComponent(name)}`;

  const project: TrackedProject | undefined =
    split.form === "shared"
      ? registry.projects.find((p) => p.slug === split.slug)
      : registry.projects.find((p) => p.suffix === split.suffix);
  if (!project) {
    return {
      kind: "response",
      response: noticeResponse({
        status: 404,
        kicker: "Unknown project",
        title: `${split.form === "shared" ? split.slug : split.projectHost} is not tracked`,
        body: "Wayback has no project at this address. Add it from the Wayback dashboard.",
        links: deps.uiOrigin ? [{ label: "Open Wayback", href: deps.uiOrigin }] : [],
      }),
    };
  }

  if (url.pathname === TOOLBAR_PATH) {
    return {
      kind: "response",
      response: new Response(TOOLBAR_SCRIPT, {
        headers: {
          "content-type": "text/javascript; charset=utf-8",
          "cache-control": "private, max-age=300",
        },
      }),
    };
  }

  const now = deps.now();
  const when = parseWhen(split.label, now);
  if (!when) {
    return {
      kind: "response",
      response: noticeResponse({
        status: 400,
        kicker: "Bad address",
        title: `"${split.label}" is not a time Wayback understands`,
        body: "Use a UTC date or time, a relative time, a deployment or a commit.",
        facts: [
          { label: "Date", value: `2026-12-01${split.tail}`, mono: true },
          { label: "Time (UTC)", value: `2026-12-01t1432${split.tail}`, mono: true },
          { label: "Relative", value: `7d-ago${split.tail}`, mono: true },
          { label: "Deployment", value: `dpl-<key>${split.tail}`, mono: true },
          { label: "Commit", value: `sha-<hash>${split.tail}`, mono: true },
        ],
        links: [{ label: "Open timeline", href: timelineFor(project.name) }],
      }),
    };
  }

  const ledger = await deps.getLedger(project.id);
  const list = intervals(ledger);
  const resolution = resolve(ledger, when);

  if (resolution.status === "unknown") {
    return {
      kind: "response",
      response: noticeResponse({
        status: 404,
        kicker: "No record",
        title:
          list.length === 0
            ? `No history recorded yet for ${project.host}`
            : `Wayback has no record of ${describeWhen(when)}`,
        body:
          list.length === 0
            ? "The ledger is empty. It fills in when the project is refreshed."
            : "No production deployment of this project matches.",
        links: [{ label: "Open timeline", href: timelineFor(project.name) }],
      }),
    };
  }

  if (resolution.status === "before") {
    const earliest = resolution.earliest;
    return {
      kind: "response",
      response: noticeResponse({
        status: 404,
        kicker: "Before history",
        title: `Nothing is recorded for ${describeWhen(when)}`,
        body: "This is earlier than the oldest production deployment Wayback knows about. Older deployments were already gone when the project was added.",
        facts: earliest
          ? [{ label: "History starts", value: formatUtc(earliest.from), mono: true }]
          : [],
        links: [
          ...(earliest
            ? [
                {
                  label: "Go to the oldest deployment",
                  href: `https://${intervalHost(earliest, split.tail)}${url.pathname}${url.search}`,
                },
              ]
            : []),
          { label: "Open timeline", href: timelineFor(project.name) },
        ],
      }),
    };
  }

  const { dep } = resolution;
  const index = indexOfInterval(list, dep.id, resolution.from);
  const older = index >= 0 ? surviving(list, index, -1) : undefined;
  const newer = index >= 0 ? surviving(list, index, 1) : undefined;

  if (url.pathname === CONTEXT_PATH) {
    const context: ToolbarContext = {
      project: project.name,
      host: project.host,
      // Links from the bar stay on the form of address the visitor came in on.
      tail: split.tail,
      timeline: timelineFor(project.name),
      current: {
        key: dep.key,
        sha: dep.sha,
        message: dep.message,
        author: dep.author,
        commitUrl: commitUrl(dep),
        from: resolution.from,
        to: resolution.to,
        source: resolution.source,
      },
      prev: older ? { label: labelForInterval(older.from, older.to), key: older.dep.key, from: older.from } : null,
      next: newer ? { label: labelForInterval(newer.from, newer.to), key: newer.dep.key, from: newer.from } : null,
    };
    return {
      kind: "response",
      response: Response.json(context, { headers: { "cache-control": "private, no-store" } }),
    };
  }

  const tombstone = (deletedNote: string): RouteResult => {
    const facts: NoticeFact[] = [];
    if (when.kind === "at") facts.push({ label: "Requested", value: formatUtc(when.t), mono: true });
    if (resolution.from !== undefined) {
      facts.push({
        label: "Was live",
        value: `${formatUtc(resolution.from)} → ${resolution.to ? formatUtc(resolution.to) : "now"}`,
        mono: true,
      });
    }
    facts.push({ label: "Deployment", value: dep.url, mono: true });
    if (dep.sha) {
      facts.push({
        label: "Commit",
        value: `${dep.sha.slice(0, 7)}${dep.message ? ` ${dep.message}` : ""}`,
        href: commitUrl(dep),
        mono: true,
      });
    }
    if (dep.author) facts.push({ label: "Author", value: dep.author });
    facts.push({ label: "Deleted", value: deletedNote, mono: true });

    const links: NoticeLink[] = [];
    const tail = `${url.pathname}${url.search}`;
    if (older) {
      links.push({
        label: `← ${formatUtc(older.from).slice(0, 16)}`,
        href: `https://${intervalHost(older, split.tail)}${tail}`,
      });
    }
    if (newer) {
      links.push({
        label: `${formatUtc(newer.from).slice(0, 16)} →`,
        href: `https://${intervalHost(newer, split.tail)}${tail}`,
      });
    }
    links.push({ label: "Open timeline", href: timelineFor(project.name) });

    return {
      kind: "response",
      response: noticeResponse({
        status: 410,
        kicker: "Deleted",
        title: "This deployment no longer exists",
        body: "Wayback only routes to deployments that Vercel still retains. It keeps a record of what was live, but no copy of the site.",
        facts,
        links,
      }),
    };
  };

  if (resolution.status === "deleted") {
    return tombstone(
      dep.deletedAt !== undefined ? `noticed ${formatUtc(dep.deletedAt)}` : "by the retention policy",
    );
  }

  if (!project.allowWrites && !READ_METHODS.has(req.method)) {
    return {
      kind: "response",
      response: Response.json(
        {
          error: "wayback_read_only",
          message: `Wayback only forwards GET and HEAD to old deployments. ${req.method} was not sent.`,
        },
        { status: 405, headers: { allow: "GET, HEAD, OPTIONS", "x-wayback": "read-only" } },
      ),
    };
  }

  // Full-page navigations are fetched here, so the toolbar can be added and
  // redirects kept inside the time machine.
  const destination = req.headers.get("sec-fetch-dest");
  const accept = req.headers.get("accept") ?? "";
  const isDocument =
    req.method === "GET" && (destination === "document" || (destination === null && accept.includes("text/html")));

  // `7d-ago`, `latest` and today's date mean something different on every
  // request. A page left open, or one that loads a chunk a minute later, would
  // mix two deployments. So a page load on a relative label moves to the fixed
  // address of the stretch it resolved to, and everything the page then loads
  // is on that address.
  if (isDocument && isRelative(when) && resolution.from !== undefined) {
    const label = labelForInterval(resolution.from, resolution.to ?? null);
    if (label !== split.label) {
      return {
        kind: "response",
        response: new Response(null, {
          status: 302,
          headers: {
            location: `https://${label}${split.tail}${url.pathname}${url.search}`,
            "cache-control": "private, no-store",
            "x-wayback-deployment": dep.id,
            "x-robots-tag": "noindex, nofollow",
          },
        }),
      };
    }
  }

  const target = `https://${dep.url}${url.pathname}${url.search}`;

  const allowCredentials = project.allowWrites === true;
  const upstreamHeaders = sanitizeHeaders(req.headers, allowCredentials);
  // Deployment URLs are protected. The bypass has to be sent explicitly.
  upstreamHeaders.set("x-vercel-protection-bypass", project.bypassSecret);

  const responseHeaders: Record<string, string> = {
    "x-wayback-deployment": dep.id,
    "x-wayback-deployment-url": dep.url,
    "x-robots-tag": "noindex, nofollow",
  };
  if (resolution.from !== undefined) {
    responseHeaders["x-wayback-live-from"] = labelForInterval(resolution.from, resolution.to ?? null);
  }

  // Data requests are fetched too, so that a cookie set by old code is dropped
  // before it reaches the browser. A rewrite cannot remove a response header.
  const isData =
    !isDocument &&
    !allowCredentials &&
    (req.method === "GET" || req.method === "HEAD") &&
    !PASSIVE_DESTINATIONS.has(destination ?? "") &&
    !req.headers.has("range") &&
    !accept.includes("text/event-stream");

  if (!isDocument && !isData) {
    return { kind: "rewrite", url: target, requestHeaders: upstreamHeaders, responseHeaders };
  }

  let fetchHeaders: Headers;
  if (isDocument) {
    // A minimal, explicit header set for pages.
    fetchHeaders = new Headers();
    for (const name of DOCUMENT_HEADERS) {
      const value = req.headers.get(name);
      if (value) fetchHeaders.set(name, value);
    }
    if (allowCredentials) {
      for (const name of CREDENTIAL_HEADERS) {
        const value = req.headers.get(name);
        if (value) fetchHeaders.set(name, value);
      }
    }
    fetchHeaders.set("x-vercel-protection-bypass", project.bypassSecret);
  } else {
    // Everything the app's own code sent (framework headers included), minus
    // credentials and platform headers, which `sanitizeHeaders` already removed.
    fetchHeaders = upstreamHeaders;
    for (const name of FETCH_UNSAFE_HEADERS) fetchHeaders.delete(name);
  }
  // Ask for an uncompressed body so it can be passed on as it streams.
  fetchHeaders.set("accept-encoding", "identity");

  let upstream: Response;
  try {
    upstream = await deps.fetch(target, { method: req.method, headers: fetchHeaders, redirect: "manual" });
  } catch {
    return {
      kind: "response",
      response: noticeResponse({
        status: 502,
        kicker: "Unreachable",
        title: "Wayback could not reach this deployment",
        facts: [{ label: "Deployment", value: dep.url, mono: true }],
        links: [{ label: "Open timeline", href: timelineFor(project.name) }],
      }),
    };
  }

  // The ledger can lag: Vercel says the deployment is gone before a refresh has noticed.
  const vercelError = upstream.headers.get("x-vercel-error") ?? "";
  if ((upstream.status === 404 || upstream.status === 410) && vercelError.startsWith("DEPLOYMENT_")) {
    return tombstone("reported by Vercel just now");
  }
  // Without a valid bypass, a protected deployment sends the visitor to Vercel's sign-in.
  const ssoRedirect = (upstream.headers.get("location") ?? "").startsWith("https://vercel.com/sso-api");
  const ssoCookie = (upstream.headers.get("set-cookie") ?? "").includes("_vercel_sso_nonce");
  if ((upstream.status === 401 || upstream.status === 302) && (ssoRedirect || ssoCookie)) {
    return {
      kind: "response",
      response: noticeResponse({
        status: 502,
        kicker: "Protected",
        title: "The deployment rejected Wayback's bypass secret",
        body: "The Protection Bypass for Automation secret stored for this project is no longer valid. Remove the project and add it again to create a new one.",
        facts: [{ label: "Deployment", value: dep.url, mono: true }],
      }),
    };
  }

  const headers = new Headers(upstream.headers);
  for (const name of ["content-encoding", "content-length", "transfer-encoding", "connection"]) {
    headers.delete(name);
  }
  // A cookie set by old code would land on the project's own domain, where
  // today's production site would read it.
  if (!project.allowWrites) headers.delete("set-cookie");
  for (const [name, value] of Object.entries(responseHeaders)) headers.set(name, value);
  headers.set("cache-control", "private, no-store");

  // Keep redirects to the project's own hosts inside this point in time.
  const location = headers.get("location");
  if (location && upstream.status >= 300 && upstream.status < 400) {
    try {
      const dest = new URL(location, target);
      const own = new Set([dep.url, project.host, `www.${project.host}`, project.host.replace(/^www\./, "")]);
      if (own.has(dest.hostname)) {
        dest.protocol = "https:";
        dest.host = split.label + split.tail;
        headers.set("location", dest.toString());
      }
    } catch {
      // Leave an unparseable Location as it is.
    }
  }

  const contentType = headers.get("content-type") ?? "";
  const isUtf8Html =
    /text\/html/i.test(contentType) && (!/charset=/i.test(contentType) || /charset=["']?utf-8/i.test(contentType));

  const body =
    isDocument && upstream.body && upstream.status === 200 && isUtf8Html
      ? upstream.body.pipeThrough(injectBeforeBodyEnd(toolbarTag(headers, `https://${split.label}${split.tail}`)))
      : upstream.body;

  return { kind: "response", response: new Response(body, { status: upstream.status, headers }) };
}

/**
 * Streams HTML through unchanged, inserting `tag` just before `</body>`. If the
 * document has no closing body tag, the tag is appended at the end.
 */
export function injectBeforeBodyEnd(tag: string): TransformStream<Uint8Array, Uint8Array> {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const MARKER = "</body>";
  let carry = "";
  let injected = false;

  return new TransformStream({
    transform(chunk, controller) {
      const text = carry + decoder.decode(chunk, { stream: true });
      if (injected) {
        if (text) controller.enqueue(encoder.encode(text));
        carry = "";
        return;
      }
      const at = text.toLowerCase().lastIndexOf(MARKER);
      if (at >= 0) {
        controller.enqueue(encoder.encode(text.slice(0, at) + tag + text.slice(at)));
        injected = true;
        carry = "";
        return;
      }
      // Hold back enough characters to recognise a marker split across chunks.
      const keep = Math.min(MARKER.length - 1, text.length);
      const out = text.slice(0, text.length - keep);
      if (out) controller.enqueue(encoder.encode(out));
      carry = text.slice(text.length - keep);
    },
    flush(controller) {
      const rest = carry + decoder.decode();
      const out = injected ? rest : rest + tag;
      if (out) controller.enqueue(encoder.encode(out));
    },
  });
}
