import { createHmac, timingSafeEqual } from "node:crypto";
import { getRegistry } from "@/lib/store";
import { applyWebhookChange, type WebhookChange } from "@/lib/sync";

export const maxDuration = 60;

type WebhookBody = {
  type?: string;
  createdAt?: number;
  payload?: {
    project?: { id?: string };
    projectId?: string;
    target?: string | null;
    deployment?: { id?: string; url?: string; meta?: Record<string, string> };
    toDeploymentId?: string;
  };
};

function validSignature(rawBody: string, signature: string | null, secret: string): boolean {
  if (!signature) return false;
  const expected = createHmac("sha1", secret).update(rawBody).digest("hex");
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Receives Vercel account webhooks. A promotion or rollback changes what is
 * live without necessarily creating a deployment, so the event time is recorded
 * directly. If an API token is configured, the ledger is then fully refreshed.
 */
export async function POST(request: Request) {
  const rawBody = await request.text();
  const registry = await getRegistry({ fresh: true });
  if (!registry.webhook) return Response.json({ error: "No webhook registered." }, { status: 404 });
  if (!validSignature(rawBody, request.headers.get("x-vercel-signature"), registry.webhook.secret)) {
    return Response.json({ error: "Invalid signature." }, { status: 403 });
  }

  const body = JSON.parse(rawBody) as WebhookBody;
  const projectId = body.payload?.project?.id ?? body.payload?.projectId;
  const project = registry.projects.find((p) => p.id === projectId);
  if (!project) return Response.json({ ignored: true });

  const at = body.createdAt ?? Date.now();
  const deployment = body.payload?.deployment;
  let change: WebhookChange | undefined;
  if (body.type === "deployment.promoted" && deployment?.id && deployment.url) {
    change = { kind: "promoted", at, deployment: { id: deployment.id, url: deployment.url, meta: deployment.meta } };
  } else if (body.type === "deployment.rollback" && body.payload?.toDeploymentId) {
    change = { kind: "rollback", at, toDeploymentId: body.payload.toDeploymentId };
  } else if (body.type === "deployment.cleanup" && deployment?.id) {
    change = { kind: "deleted", at, deploymentId: deployment.id };
  }
  if (!change) return Response.json({ ignored: true, type: body.type });

  return Response.json({ type: body.type, ...(await applyWebhookChange(project, change)) });
}
