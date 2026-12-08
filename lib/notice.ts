/**
 * Self-contained HTML pages that Wayback serves on a dated hostname when there
 * is no deployment to route to. They use inline styles and no scripts, because
 * every other path on that hostname belongs to the tracked site.
 */

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** `2026-12-01 14:32:05 UTC` */
export function formatUtc(t: number): string {
  return `${new Date(t).toISOString().slice(0, 19).replace("T", " ")} UTC`;
}

export type NoticeFact = { label: string; value: string; href?: string; mono?: boolean };
export type NoticeLink = { label: string; href: string };

export type Notice = {
  status: number;
  /** Short word shown above the title, such as "Deleted". */
  kicker: string;
  title: string;
  body?: string;
  facts?: NoticeFact[];
  links?: NoticeLink[];
};

const STYLE = `
:root{color-scheme:dark}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;background:#0a0a0a;color:#ededed;
font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;-webkit-font-smoothing:antialiased}
main{width:100%;max-width:560px;border:1px solid #2e2e2e;border-radius:12px;background:#000;padding:28px}
.kicker{font:12px/1 ui-monospace,"SF Mono",Menlo,monospace;letter-spacing:.08em;text-transform:uppercase;color:#a1a1a1;
display:flex;gap:8px;align-items:center;margin:0 0 14px}
.dot{width:8px;height:8px;border-radius:50%;background:#ffb224}
h1{font-size:22px;line-height:1.25;font-weight:600;letter-spacing:-.02em;margin:0 0 8px}
p{margin:0 0 18px;color:#a1a1a1}
dl{margin:0 0 20px;border-top:1px solid #1f1f1f}
.row{display:flex;gap:16px;padding:9px 0;border-bottom:1px solid #1f1f1f}
dt{flex:0 0 108px;color:#a1a1a1}
dd{margin:0;min-width:0;overflow-wrap:anywhere}
.mono{font-family:ui-monospace,"SF Mono",Menlo,monospace;font-size:13px}
a{color:#52a8ff;text-decoration:none}
a:hover{text-decoration:underline}
nav{display:flex;flex-wrap:wrap;gap:8px}
nav a{border:1px solid #2e2e2e;border-radius:6px;padding:6px 12px;color:#ededed}
nav a:hover{background:#1a1a1a;text-decoration:none}
`;

export function renderNotice(notice: Notice): string {
  const facts = (notice.facts ?? [])
    .map((f) => {
      const text = escapeHtml(f.value);
      const inner = f.href ? `<a href="${escapeHtml(f.href)}">${text}</a>` : text;
      return `<div class="row"><dt>${escapeHtml(f.label)}</dt><dd${f.mono ? ' class="mono"' : ""}>${inner}</dd></div>`;
    })
    .join("");
  const links = (notice.links ?? [])
    .map((l) => `<a href="${escapeHtml(l.href)}">${escapeHtml(l.label)}</a>`)
    .join("");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${escapeHtml(notice.title)} · Wayback</title>
<style>${STYLE}</style>
</head>
<body>
<main>
<p class="kicker"><span class="dot"></span>Wayback · ${escapeHtml(notice.kicker)}</p>
<h1>${escapeHtml(notice.title)}</h1>
${notice.body ? `<p>${escapeHtml(notice.body)}</p>` : ""}
${facts ? `<dl>${facts}</dl>` : ""}
${links ? `<nav>${links}</nav>` : ""}
</main>
</body>
</html>`;
}

export function noticeResponse(notice: Notice): Response {
  return new Response(renderNotice(notice), {
    status: notice.status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "private, no-store",
      "x-robots-tag": "noindex, nofollow",
      "x-wayback": notice.kicker.toLowerCase().replaceAll(" ", "-"),
    },
  });
}
