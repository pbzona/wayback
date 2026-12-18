import { env } from "@/lib/config";
import { refreshAll } from "@/lib/sync";
import { hasApiAccess } from "@/lib/vercel";

export const maxDuration = 120;

/**
 * Runs on a schedule (see vercel.json). Repairs anything a missed webhook left
 * out and notices deployments the retention policy has deleted.
 */
export async function GET(request: Request) {
  const secret = env.cronSecret();
  if (!secret?.trim() || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return Response.json({ error: "Unauthorized." }, { status: 401 });
  }
  if (!hasApiAccess()) {
    return Response.json({ skipped: "WAYBACK_VERCEL_TOKEN is not set, so there is nothing to reconcile with." });
  }
  return Response.json({ at: new Date().toISOString(), results: await refreshAll() });
}
