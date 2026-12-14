/** Refreshes a project's ledger from the Vercel API. */

import { addEvent, mergeSnapshot, type Ledger, type LedgerEvent, type SnapshotDeployment } from "./ledger";
import { toSnapshotDeployment } from "./snapshot";
import { getRegistry, updateLedger, type TrackedProject } from "./store";
import { getProject, hasApiAccess, listProductionDeployments, type ApiDeployment } from "./vercel";

export type RefreshResult = {
  project: string;
  changed: boolean;
  deployments: number;
  events: number;
  deleted: number;
};

/**
 * Reads the project's production deployments, merges them into the stored
 * ledger and saves it if anything changed. `extraEvent` is a promotion or
 * rollback reported by a webhook, which the deployments list cannot show.
 */
export async function refreshProject(
  project: TrackedProject,
  extraEvent?: LedgerEvent,
): Promise<RefreshResult> {
  const [listing, apiProject] = await Promise.all([
    listProductionDeployments(project.id),
    getProject(project.id),
  ]);

  const deployments = listing.deployments
    .map((d) => toSnapshotDeployment(d, project.name))
    .filter((d): d is SnapshotDeployment => d !== null);

  const now = Date.now();
  // Applied to whatever is stored at the moment of writing, not to a copy read
  // earlier, so an event a webhook saved in the meantime is kept.
  const { ledger: next, changed } = await updateLedger(
    project.id,
    (stored) => {
      let merged: Ledger = mergeSnapshot(stored, {
        deployments,
        complete: listing.complete,
        // With a webhook event in hand, that event is the better record of the change.
        currentProductionId: extraEvent ? undefined : apiProject.targets?.production?.id,
        now,
      });
      if (extraEvent && merged.deployments[extraEvent.id]) merged = addEvent(merged, extraEvent);
      return merged;
    },
    now,
  );

  return {
    project: project.name,
    changed,
    deployments: Object.keys(next.deployments).length,
    events: next.events.length,
    deleted: Object.values(next.deployments).filter((d) => d.deletedAt !== undefined).length,
  };
}

/** Refreshes every tracked project. One failure does not stop the others. */
export async function refreshAll(): Promise<(RefreshResult | { project: string; error: string })[]> {
  const registry = await getRegistry({ fresh: true });
  return Promise.all(
    registry.projects.map(async (project) => {
      try {
        return await refreshProject(project);
      } catch (error) {
        return { project: project.name, error: error instanceof Error ? error.message : String(error) };
      }
    }),
  );
}

export type WebhookChange =
  | { kind: "promoted"; at: number; deployment: { id: string; url: string; meta?: Record<string, string> } }
  | { kind: "rollback"; at: number; toDeploymentId: string }
  | { kind: "deleted"; at: number; deploymentId: string };

/** What a webhook does to a ledger. Pure: it may run again on a newer copy. */
export function applyChange(stored: Ledger, project: TrackedProject, change: WebhookChange): Ledger {
  let next: Ledger = stored;

  if (change.kind === "promoted") {
    const api: ApiDeployment = {
      uid: change.deployment.id,
      url: change.deployment.url,
      created: stored.deployments[change.deployment.id]?.created ?? change.at,
      state: "READY",
      aliasAssigned: null,
      meta: change.deployment.meta,
    };
    const snapshot = toSnapshotDeployment(api, project.name);
    if (snapshot) {
      next = mergeSnapshot(next, { deployments: [snapshot], complete: false, now: change.at });
      next = addEvent(next, { at: change.at, id: snapshot.id, source: "webhook" });
    }
  } else if (change.kind === "rollback") {
    if (next.deployments[change.toDeploymentId]) {
      next = addEvent(next, { at: change.at, id: change.toDeploymentId, source: "webhook" });
    }
  } else {
    const existing = next.deployments[change.deploymentId];
    if (existing && existing.deletedAt === undefined) {
      next = {
        ...next,
        deployments: { ...next.deployments, [existing.id]: { ...existing, deletedAt: change.at } },
      };
    }
  }

  return next;
}

/**
 * Applies a webhook to the ledger. A promotion's payload carries everything the
 * ledger stores, so this works even when Wayback has no API token. With a
 * token, a full refresh then fills in anything the payload left out.
 */
export async function applyWebhookChange(
  project: TrackedProject,
  change: WebhookChange,
): Promise<{ changed: boolean; refreshed: boolean }> {
  const { changed } = await updateLedger(project.id, (stored) => applyChange(stored, project, change));

  if (!hasApiAccess()) return { changed, refreshed: false };
  const refreshed = await refreshProject(project);
  return { changed: changed || refreshed.changed, refreshed: true };
}
