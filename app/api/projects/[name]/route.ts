import { tailsFor } from "@/lib/address";
import { canManage, fromOtherOrigin, otherOriginResponse, toPublicProject } from "@/lib/admin";
import { intervals } from "@/lib/ledger";
import { offboardProject } from "@/lib/onboard";
import { findProject, getLedger, getRegistry } from "@/lib/store";
import { refreshProject } from "@/lib/sync";
import { labelForInterval } from "@/lib/when";

export const maxDuration = 60;

type Ctx = RouteContext<"/api/projects/[name]">;

/** The project and its production history, oldest first. */
export async function GET(_request: Request, ctx: Ctx) {
  const { name } = await ctx.params;
  const registry = await getRegistry({ fresh: true });
  const project = findProject(registry, name);
  if (!project) return Response.json({ error: "Not tracked." }, { status: 404 });
  const ledger = await getLedger(project.id, { fresh: true });
  const tails = tailsFor(project, registry.hostDomain?.domain);
  return Response.json({
    project: toPublicProject(project),
    tails,
    updatedAt: ledger.updatedAt,
    intervals: intervals(ledger).map((it) => ({
      from: it.from,
      to: it.to,
      // The fixed address of this stretch of history, if the project has an address yet.
      host: tails[0] ? `${labelForInterval(it.from, it.to)}${tails[0]}` : null,
      deployment: it.dep,
    })),
  });
}

/** Refreshes the ledger from the Vercel API. */
export async function POST(request: Request, ctx: Ctx) {
  if (fromOtherOrigin(request)) return otherOriginResponse();
  if (!canManage()) return Response.json({ error: "Changes are disabled, or WAYBACK_VERCEL_TOKEN is not set." }, { status: 403 });
  const { name } = await ctx.params;
  const registry = await getRegistry({ fresh: true });
  const project = findProject(registry, name);
  if (!project) return Response.json({ error: "Not tracked." }, { status: 404 });
  return Response.json(await refreshProject(project));
}

/** Stops tracking the project and undoes what onboarding created. */
export async function DELETE(request: Request, ctx: Ctx) {
  if (fromOtherOrigin(request)) return otherOriginResponse();
  if (!canManage()) return Response.json({ error: "Changes are disabled, or WAYBACK_VERCEL_TOKEN is not set." }, { status: 403 });
  const { name } = await ctx.params;
  try {
    return Response.json({ steps: await offboardProject(name) });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : String(error) },
      { status: 404 },
    );
  }
}
