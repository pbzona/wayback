/**
 * Guards for the routes and actions that change things.
 *
 * Wayback relies on Vercel Authentication on its own project, so everything is
 * team-only by default. If the project is ever opened to the public, set
 * WAYBACK_ADMIN=off so that nobody can add or remove tracked projects.
 */

import type { TrackedProject } from "./store";
import { hasApiAccess } from "./vercel";

export function adminEnabled(): boolean {
  return process.env.WAYBACK_ADMIN !== "off";
}

/** True if this deployment can add, refresh and remove projects itself. */
export function canManage(): boolean {
  return adminEnabled() && hasApiAccess();
}

export function assertAdmin(): void {
  if (!adminEnabled()) {
    throw new Error("Changes are disabled on this deployment (WAYBACK_ADMIN=off).");
  }
  if (!hasApiAccess()) {
    throw new Error(
      "WAYBACK_VERCEL_TOKEN is not set, so this deployment cannot call the Vercel API. Run `pnpm wayback` locally instead.",
    );
  }
}

/** A tracked project without its bypass secret, safe to send to a browser. */
export type PublicProject = Omit<TrackedProject, "bypassSecret" | "dnsRecordId">;

export function toPublicProject(project: TrackedProject): PublicProject {
  const { bypassSecret: _secret, dnsRecordId: _record, ...rest } = project;
  void _secret;
  void _record;
  return rest;
}
