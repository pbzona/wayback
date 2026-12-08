/** Display helpers shared by the UI. */

/** `2026-12-01 14:32 UTC` */
export function utcMinute(t: number): string {
  return `${new Date(t).toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

/** `Dec 1, 14:32` in UTC, for dense lists. */
export function utcShort(t: number): string {
  const d = new Date(t);
  const month = d.toLocaleString("en-US", { month: "short", timeZone: "UTC" });
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${month} ${d.getUTCDate()}, ${hh}:${mm}`;
}

/** `3d 4h`, `5h 12m`, `8m`, `40s` */
export function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d}d ${h % 24}h` : `${d}d`;
}

/** `2 hours ago`, `3 days ago` */
export function ago(t: number, now: number): string {
  return `${duration(now - t)} ago`;
}
