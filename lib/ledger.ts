/**
 * The ledger: a small, metadata-only record of which deployment was serving
 * production when. It holds no page content. Pure functions only, so it can be
 * unit tested without any network access.
 */

import type { When } from "./when";

export type Deployment = {
  /** Vercel deployment ID, `dpl_...`. */
  id: string;
  /** Deployment hostname, `gonzo-kyppdhqrj-zilphona.vercel.app`. */
  url: string;
  /** Lowercase key used in `dpl-<key>` hostnames. */
  key: string;
  created: number;
  sha?: string;
  message?: string;
  author?: string;
  ref?: string;
  /** `https://github.com/org/repo`, when known. */
  repoUrl?: string;
  /** When the retention policy will delete it, if Vercel has said. */
  expiration?: number;
  /** When Wayback first noticed the deployment was gone. */
  deletedAt?: number;
};

export type LedgerEvent = {
  /** The instant this deployment started serving production. */
  at: number;
  id: string;
  /** alias: from the deployments list. webhook: promotion or rollback event. observed: noticed by a refresh. */
  source: "alias" | "webhook" | "observed";
};

export type Ledger = {
  version: 1;
  projectId: string;
  updatedAt: number;
  deployments: Record<string, Deployment>;
  events: LedgerEvent[];
};

/** One production deployment as reported by the Vercel API, reduced to what the ledger needs. */
export type SnapshotDeployment = Omit<Deployment, "deletedAt"> & {
  /** When it was given the production alias, or null if it never was. */
  liveAt: number | null;
  /** True if the API reports it as deleted. */
  deleted: boolean;
};

export type Snapshot = {
  deployments: SnapshotDeployment[];
  /** True if `deployments` is the full list, so anything missing has been deleted. */
  complete: boolean;
  /** The deployment the project reports as current production, if known. */
  currentProductionId?: string;
  now: number;
};

export type Interval = {
  dep: Deployment;
  from: number;
  /** null while it is still the live production deployment. */
  to: number | null;
  /** How `from` is known. See `LedgerEvent.source`. */
  source: LedgerEvent["source"];
};

export type Resolution =
  | {
      status: "live" | "deleted";
      dep: Deployment;
      /** Absent for a deployment that never served production. */
      from?: number;
      to?: number | null;
      source?: LedgerEvent["source"];
      prev?: Interval;
      next?: Interval;
    }
  | { status: "before"; earliest?: Interval }
  | { status: "unknown" };

export function emptyLedger(projectId: string): Ledger {
  return { version: 1, projectId, updatedAt: 0, deployments: {}, events: [] };
}

/**
 * Sorts events by time and drops any event whose predecessor is the same
 * deployment. Two reports of the same promotion (the alias timestamp and a
 * webhook a moment later) collapse into the earlier one, while a rollback to an
 * older deployment is kept because something else was live in between.
 */
export function normalizeEvents(events: LedgerEvent[]): LedgerEvent[] {
  const sorted = [...events].sort((a, b) => a.at - b.at);
  const out: LedgerEvent[] = [];
  for (const ev of sorted) {
    if (out.length > 0 && out[out.length - 1].id === ev.id) continue;
    out.push(ev);
  }
  return out;
}

export function addEvent(ledger: Ledger, ev: LedgerEvent): Ledger {
  return { ...ledger, events: normalizeEvents([...ledger.events, ev]) };
}

/**
 * Merges what the Vercel API reports now into the stored ledger. Events are only
 * ever added, so intervals recorded earlier survive even if the API later
 * reports a different alias time for the same deployment.
 */
export function mergeSnapshot(ledger: Ledger, snap: Snapshot): Ledger {
  const deployments: Record<string, Deployment> = { ...ledger.deployments };
  const events: LedgerEvent[] = [...ledger.events];
  const seen = new Set<string>();

  for (const s of snap.deployments) {
    const { liveAt, deleted, ...meta } = s;
    const existing = deployments[s.id];
    const next: Deployment = { ...existing, ...meta };
    if (deleted) {
      next.deletedAt = existing?.deletedAt ?? snap.now;
    } else {
      // Present and not deleted: it exists, including after a restore.
      delete next.deletedAt;
      seen.add(s.id);
    }
    deployments[s.id] = next;

    if (liveAt !== null && !events.some((e) => e.id === s.id && e.at === liveAt)) {
      events.push({ at: liveAt, id: s.id, source: "alias" });
    }
  }

  if (snap.complete) {
    for (const id of Object.keys(deployments)) {
      if (!seen.has(id) && deployments[id].deletedAt === undefined) {
        deployments[id] = { ...deployments[id], deletedAt: snap.now };
      }
    }
  }

  let normalized = normalizeEvents(events);

  // A rollback changes production without creating a deployment. If the project
  // says something other than our latest event is live, record that we saw it.
  const current = snap.currentProductionId;
  if (current && deployments[current]) {
    const last = normalized[normalized.length - 1];
    if (!last || last.id !== current) {
      normalized = normalizeEvents([
        ...normalized,
        { at: snap.now, id: current, source: "observed" },
      ]);
    }
  }

  return { ...ledger, deployments, events: normalized };
}

/** True if two ledgers differ in anything other than `updatedAt`. */
export function ledgerChanged(a: Ledger, b: Ledger): boolean {
  const strip = (l: Ledger) => JSON.stringify({ ...l, updatedAt: 0 });
  return strip(a) !== strip(b);
}

/** The production history as intervals, oldest first. */
export function intervals(ledger: Ledger): Interval[] {
  const events = normalizeEvents(ledger.events).filter((e) => ledger.deployments[e.id]);
  // Filtering can put two events for one deployment side by side; merge them.
  const merged: LedgerEvent[] = [];
  for (const ev of events) {
    if (merged.length > 0 && merged[merged.length - 1].id === ev.id) continue;
    merged.push(ev);
  }
  return merged.map((ev, i) => ({
    dep: ledger.deployments[ev.id],
    from: ev.at,
    to: i + 1 < merged.length ? merged[i + 1].at : null,
    source: ev.source,
  }));
}

function resolved(list: Interval[], index: number): Resolution {
  const it = list[index];
  return {
    status: it.dep.deletedAt === undefined ? "live" : "deleted",
    dep: it.dep,
    from: it.from,
    to: it.to,
    source: it.source,
    prev: index > 0 ? list[index - 1] : undefined,
    next: index + 1 < list.length ? list[index + 1] : undefined,
  };
}

/** Finds the deployment a "when" label refers to. */
export function resolve(ledger: Ledger, when: When): Resolution {
  const list = intervals(ledger);

  if (when.kind === "latest") {
    return list.length > 0 ? resolved(list, list.length - 1) : { status: "unknown" };
  }

  if (when.kind === "at") {
    if (list.length === 0) return { status: "unknown" };
    if (when.t < list[0].from) return { status: "before", earliest: list[0] };
    let index = 0;
    for (let i = 0; i < list.length; i++) {
      if (list[i].from <= when.t) index = i;
      else break;
    }
    return resolved(list, index);
  }

  const dep =
    when.kind === "dpl"
      ? Object.values(ledger.deployments).find(
          (d) => d.key === when.key || d.id.replace(/^dpl_/, "").toLowerCase() === when.key,
        )
      : Object.values(ledger.deployments)
          .filter((d) => d.sha?.toLowerCase().startsWith(when.prefix))
          .sort((a, b) => b.created - a.created)[0];
  if (!dep) return { status: "unknown" };

  // Prefer the most recent interval in which this deployment was live.
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i].dep.id === dep.id) return resolved(list, i);
  }
  // It exists but never served production, such as a staged deployment.
  return { status: dep.deletedAt === undefined ? "live" : "deleted", dep };
}

/**
 * Derives the `dpl-<key>` key from a deployment hostname. Vercel generates
 * `<project>-<9 random chars>-<scope>.vercel.app`; the random part is the key.
 */
export function deploymentKey(id: string, url: string, projectName: string): string {
  const host = url.toLowerCase();
  const base = host.replace(/\.vercel\.app$/, "");
  const prefix = `${projectName.toLowerCase()}-`;
  if (base.startsWith(prefix)) {
    const candidate = base.slice(prefix.length).split("-")[0];
    if (/^[a-z0-9]{6,12}$/.test(candidate)) return candidate;
  }
  // The project may have had another name when this deployment was made. Take
  // the last nine-character segment that still has a scope segment after it.
  const renamed = /^.*-([a-z0-9]{9})-.+\.vercel\.app$/.exec(host);
  if (renamed) return renamed[1];
  return id.replace(/^dpl_/, "").toLowerCase();
}
