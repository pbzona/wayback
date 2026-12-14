import { connection } from "next/server";
import { canManage, fromOtherOrigin, otherOriginResponse, toPublicProject } from "@/lib/admin";
import { tailsFor } from "@/lib/address";
import { onboardProject } from "@/lib/onboard";
import { getRegistry } from "@/lib/store";

export const maxDuration = 60;

/** Lists tracked projects. Never includes bypass secrets. */
export async function GET() {
  // Read on every request, never prerendered at build time.
  await connection();
  const registry = await getRegistry({ fresh: true });
  return Response.json({
    hostDomain: registry.hostDomain?.domain ?? null,
    projects: registry.projects.map((project) => ({
      ...toPublicProject(project),
      // Every form of address, preferred first. A hostname is a "when" label plus one of these.
      tails: tailsFor(project, registry.hostDomain?.domain),
    })),
    webhook: registry.webhook ? { id: registry.webhook.id, url: registry.webhook.url } : null,
  });
}

/**
 * Adds a project: `{ "project": "<name or id>", "ownDomain": false }`. Safe to
 * call again. `ownDomain` also serves it under its own domain.
 */
export async function POST(request: Request) {
  if (fromOtherOrigin(request)) return otherOriginResponse();
  if (!canManage()) return Response.json({ error: "Changes are disabled, or WAYBACK_VERCEL_TOKEN is not set." }, { status: 403 });
  const body = (await request.json().catch(() => null)) as { project?: string; ownDomain?: boolean } | null;
  if (!body?.project) return Response.json({ error: "Missing `project`." }, { status: 400 });
  try {
    const result = await onboardProject(body.project, { ownDomain: body.ownDomain === true });
    return Response.json({
      project: toPublicProject(result.project),
      tails: result.tails,
      steps: result.steps,
      manualDns: result.manualDns ?? null,
      ledger: result.ledger ?? null,
    });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : String(error) },
      { status: 422 },
    );
  }
}
