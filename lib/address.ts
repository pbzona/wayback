/**
 * Where a tracked project's dated hostnames live. There are two forms:
 *
 *   shared   <when>--<slug>.<wayback domain>      2026-12-01t1432--gonzo.wayback.example
 *   own      <when>.wayback.<the project's host>  2026-12-01t1432.wayback.gonzo.example.com
 *
 * The shared form is the default. One wildcard on one domain covers every
 * project, so tracking a project needs no domain, certificate or DNS step, and
 * old pages are not on the same site as the project's production domain.
 *
 * The own form is opt-in per project. It reads more naturally, but it needs a
 * wildcard and a DNS record for each project, and an old page there shares
 * cookies with production.
 *
 * A "tail" is everything after the "when" label, separator included, so a
 * hostname is always `label + tail`.
 *
 * Pure, so it is unit tested and safe to run in the browser.
 */

export type Addressed = {
  /** The project's label in shared hostnames. Absent until a shared domain is set up. */
  slug?: string;
  /** `wayback.<host>`, for a project that also has hostnames under its own domain. */
  suffix?: string;
};

export const sharedTail = (slug: string, hostDomain: string) => `--${slug}.${hostDomain}`;
export const ownTail = (suffix: string) => `.${suffix}`;

/** Every tail a project can be reached on, the preferred one first. */
export function tailsFor(project: Addressed, hostDomain: string | undefined): string[] {
  const tails: string[] = [];
  if (project.slug && hostDomain) tails.push(sharedTail(project.slug, hostDomain));
  if (project.suffix) tails.push(ownTail(project.suffix));
  return tails;
}

/**
 * A DNS label holds 63 characters. The longest "when" label Wayback writes is
 * a millisecond timestamp (20), and the separator takes two more.
 */
const MAX_SLUG = 40;

/**
 * Turns a project name into its label in shared hostnames: lowercase letters,
 * digits and single hyphens. It never contains `--`, which is what separates it
 * from the "when" label. `taken` holds the slugs other projects already use.
 */
export function slugFor(name: string, taken: Iterable<string> = []): string {
  const clean = (value: string) => value.replace(/^-+|-+$/g, "");
  const base = clean(name.toLowerCase().replace(/[^a-z0-9]+/g, "-")).slice(0, MAX_SLUG);
  const slug = clean(base) || "project";
  const used = new Set(taken);
  if (!used.has(slug)) return slug;
  for (let n = 2; ; n++) {
    const ending = `-${n}`;
    const candidate = clean(slug.slice(0, MAX_SLUG - ending.length)) + ending;
    if (!used.has(candidate)) return candidate;
  }
}

/**
 * Accepts a domain as people type it (`https://Wayback.Example/`, `*.wayback.example`)
 * and returns the bare lowercase name, or null if it is not a domain.
 */
export function normalizeDomain(raw: string): string | null {
  const domain = raw
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, "")
    .replace(/\/.*$/, "")
    .replace(/^\*\./, "")
    .replace(/\.$/, "");
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(domain) ? domain : null;
}
