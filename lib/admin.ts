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

/**
 * True if a browser sent this request from a page on another origin.
 *
 * Dated hostnames on the shared domain are subdomains of the UI's domain, so
 * an old page there is on the same site as the UI. A browser attaches cookies
 * to requests between hosts on one site, including the cookie that says the
 * visitor is signed in, so being signed in does not show that the UI itself
 * made the request. Every route that changes something checks this first.
 *
 * A request with neither header did not come from a page (the CLI, curl), and
 * is left to the other checks.
 */
export function fromOtherOrigin(request: Request): boolean {
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") return true;
  const origin = request.headers.get("origin");
  if (!origin) return false;
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  try {
    return new URL(origin).host !== host;
  } catch {
    return true;
  }
}

/** The response for a request that `fromOtherOrigin` rejects. */
export function otherOriginResponse(): Response {
  return Response.json({ error: "Changes must come from the Wayback UI itself." }, { status: 403 });
}

/** A tracked project without its bypass secret, safe to send to a browser. */
export type PublicProject = Omit<TrackedProject, "bypassSecret" | "dnsRecordId">;

export function toPublicProject(project: TrackedProject): PublicProject {
  const { bypassSecret: _secret, dnsRecordId: _record, ...rest } = project;
  void _secret;
  void _record;
  return rest;
}
