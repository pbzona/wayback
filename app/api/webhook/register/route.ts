import { canManage } from "@/lib/admin";
import { env } from "@/lib/config";
import { ensureWebhook, removeWebhook } from "@/lib/onboard";

/** Registers the team-level webhook once. */
export async function POST() {
  if (!canManage()) return Response.json({ error: "Changes are disabled, or WAYBACK_VERCEL_TOKEN is not set." }, { status: 403 });
  const origin = env.uiOrigin();
  if (!origin) return Response.json({ error: "WAYBACK_UI_ORIGIN is not set." }, { status: 500 });
  try {
    return Response.json(await ensureWebhook(origin));
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : String(error) },
      { status: 502 },
    );
  }
}

export async function DELETE() {
  if (!canManage()) return Response.json({ error: "Changes are disabled, or WAYBACK_VERCEL_TOKEN is not set." }, { status: 403 });
  return Response.json(await removeWebhook());
}
