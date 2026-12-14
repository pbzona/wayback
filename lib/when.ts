/**
 * Parsing of the "when" label: the first part of a dated hostname.
 *
 *   2026-12-01--gonzo.wayback.example            end of that UTC day
 *   2026-12-01t1432--gonzo.wayback.example       that UTC minute
 *   2026-12-01t143205--gonzo.wayback.example     that UTC second
 *   2026-12-01t143205123--gonzo.wayback.example  that UTC millisecond
 *   7d-ago--gonzo.wayback.example                relative to now (m, h, d, w)
 *   dpl-kyppdhqrj--gonzo.wayback.example         one exact deployment
 *   sha-ad108fe--gonzo.wayback.example           the deployment built from a commit
 *   latest--gonzo.wayback.example                whatever is live now
 *
 * The same labels work under a project's own domain, as
 * `2026-12-01.wayback.gonzo.example.com`. See `address.ts` for the two forms.
 *
 * DNS labels are case-insensitive and limited to letters, digits and hyphens,
 * which is why times use `t1432` and not `T14:32`.
 *
 * Some labels are relative: `7d-ago`, `latest`, and any date or time that has
 * not passed yet. What they mean changes as time passes, so they are entry
 * points only. The router redirects a page load on one to a fixed address.
 */

export type When =
  /** `relative` is set when `t` was worked out from the current time. */
  | { kind: "at"; t: number; relative?: true }
  | { kind: "dpl"; key: string }
  | { kind: "sha"; prefix: string }
  | { kind: "latest" };

const UNIT_MS: Record<string, number> = {
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
  w: 604_800_000,
};

export function parseWhen(rawLabel: string, now: number): When | null {
  const label = rawLabel.toLowerCase();

  if (label === "latest" || label === "now") return { kind: "latest" };

  const dpl = /^dpl-([a-z0-9]{6,40})$/.exec(label);
  if (dpl) return { kind: "dpl", key: dpl[1] };

  const sha = /^sha-([0-9a-f]{6,40})$/.exec(label);
  if (sha) return { kind: "sha", prefix: sha[1] };

  const rel = /^(\d{1,5})([mhdw])-ago$/.exec(label);
  if (rel) return { kind: "at", t: now - Number(rel[1]) * UNIT_MS[rel[2]], relative: true };

  const abs = /^(\d{4})-(\d{2})-(\d{2})(?:t(\d{2})(\d{2})(?:(\d{2})(\d{3})?)?)?z?$/.exec(label);
  if (abs) {
    const [, y, mo, d, h, mi, s, ms] = abs;
    const year = Number(y);
    const month = Number(mo);
    const day = Number(d);
    const hasTime = h !== undefined;
    const hour = hasTime ? Number(h) : 23;
    const minute = hasTime ? Number(mi) : 59;
    const second = hasTime ? (s !== undefined ? Number(s) : 0) : 59;
    if (month < 1 || month > 12 || day < 1 || day > 31) return null;
    if (hour > 23 || minute > 59 || second > 59) return null;
    const milli = hasTime ? (ms !== undefined ? Number(ms) : 0) : 999;
    const t = Date.UTC(year, month - 1, day, hour, minute, second, milli);
    // Reject dates that roll over, such as 2026-02-31.
    const check = new Date(t);
    if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
    // A date-only label means "the end of that day", but never later than now.
    // A moment that has not happened yet means "now", which is relative.
    return t > now ? { kind: "at", t: now, relative: true } : { kind: "at", t };
  }

  return null;
}

/** Formats a UTC instant as a hostname label, to the second: `2026-12-01t143205`. */
export function labelForInstant(t: number): string {
  const d = new Date(t);
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return (
    `${p(d.getUTCFullYear(), 4)}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}` +
    `t${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`
  );
}

/**
 * The shortest label for a UTC instant: `2026-12-01t1432` on a whole minute,
 * `2026-12-01t143205` otherwise. Used for addresses people read and share.
 */
export function labelForMoment(t: number): string {
  const full = labelForInstant(t);
  return full.endsWith("00") && new Date(t).getUTCSeconds() === 0 ? full.slice(0, -2) : full;
}

/** True if the label's meaning depends on when it is read. */
export function isRelative(when: When): boolean {
  return when.kind === "latest" || (when.kind === "at" && when.relative === true);
}

/**
 * The fixed address of one stretch of production history: the first whole
 * second at which it was live. Naming the interval by its time, not by its
 * deployment, keeps apart the two stretches of a deployment that was rolled
 * back to: in a history of A, B, A the first and last intervals get different
 * labels. A stretch that began and ended inside one second is named to the
 * millisecond instead.
 */
export function labelForInterval(from: number, to: number | null): string {
  const second = Math.ceil(from / 1000) * 1000;
  if (to === null || second < to) return labelForMoment(second);
  return labelForInstant(from) + String(new Date(from).getUTCMilliseconds()).padStart(3, "0");
}

export type WaybackHost = {
  /** The first part of the hostname: a date, a time, `7d-ago`, `dpl-<key>` and so on. */
  label: string;
  /** Everything after the label, separator included. The hostname is `label + tail`. */
  tail: string;
} & (
  | { form: "shared"; slug: string }
  | { form: "own"; suffix: string; projectHost: string }
);

/**
 * A cheap test for "this might be a dated hostname", used to let requests for
 * the Wayback UI through without reading anything. It can say yes to a host
 * that `splitWaybackHost` then rejects, and never the other way round.
 */
export function looksLikeWaybackHost(rawHost: string | null): boolean {
  if (!rawHost) return false;
  const host = rawHost.toLowerCase();
  return host.includes(".wayback.") || host.split(".")[0].includes("--");
}

/**
 * Splits a dated hostname into the "when" label and the project it names.
 * See `address.ts` for the two forms. `hostDomain` is the shared domain, if one
 * is set up. Returns null for any other hostname, such as the UI's own.
 */
export function splitWaybackHost(rawHost: string | null, hostDomain?: string): WaybackHost | null {
  if (!rawHost) return null;
  const host = rawHost.toLowerCase().replace(/:\d+$/, "");

  if (hostDomain && (host === hostDomain || host.endsWith(`.${hostDomain}`))) {
    const first = host.slice(0, Math.max(0, host.length - hostDomain.length - 1));
    // The label never contains `--`, so the first one is the separator.
    const at = first.indexOf("--");
    if (/^[a-z0-9-]+$/.test(first) && at > 0 && at + 2 < first.length) {
      const slug = first.slice(at + 2);
      return { form: "shared", label: first.slice(0, at), slug, tail: `--${slug}.${hostDomain}` };
    }
    // Anything else on the shared domain is the UI's, even if the domain is
    // named `wayback.example` and so looks like the other form.
    return null;
  }

  const m = /^([a-z0-9-]+)\.wayback\.(.+)$/.exec(host);
  if (!m) return null;
  const suffix = `wayback.${m[2]}`;
  return { form: "own", label: m[1], projectHost: m[2], suffix, tail: `.${suffix}` };
}
