/** A thin client for the parts of the Vercel REST API that Wayback uses. */

import { env } from "./config";

export class VercelApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
    this.name = "VercelApiError";
  }
}

type Query = Record<string, string | number | undefined>;

/**
 * How a request reaches the Vercel API. The deployed app uses `fetch` with
 * WAYBACK_VERCEL_TOKEN. The local CLI (`pnpm wayback`) swaps in a transport
 * that goes through the `vercel` CLI's own login, so no token is needed there.
 */
export type Transport = (request: {
  method: string;
  /** Path with query string, including `teamId`. */
  path: string;
  body?: unknown;
}) => Promise<{ status: number; json: unknown; message?: string }>;

const fetchTransport: Transport = async ({ method, path, body }) => {
  const res = await fetch(`https://api.vercel.com${path}`, {
    method,
    headers: {
      authorization: `Bearer ${env.token()}`,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    cache: "no-store",
  });
  const text = await res.text();
  return { status: res.status, json: text ? safeJson(text) : undefined };
};

let transport: Transport = fetchTransport;

export function setTransport(next: Transport): void {
  transport = next;
}

/** True if this process can call the Vercel API at all. */
export function hasApiAccess(): boolean {
  return transport !== fetchTransport || env.hasToken();
}

async function api<T>(
  path: string,
  init: { method?: string; body?: unknown; query?: Query } = {},
): Promise<T> {
  const params = new URLSearchParams({ teamId: env.teamId() });
  for (const [key, value] of Object.entries(init.query ?? {})) {
    if (value !== undefined) params.set(key, String(value));
  }
  const method = init.method ?? "GET";
  const res = await transport({ method, path: `${path}?${params}`, body: init.body });
  if (res.status < 200 || res.status >= 300) {
    const err = (res.json as { error?: { code?: string; message?: string } } | undefined)?.error;
    throw new VercelApiError(
      res.status,
      err?.code ?? "unknown",
      err?.message ?? res.message ?? `Vercel API ${method} ${path} failed with ${res.status}`,
    );
  }
  return res.json as T;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------- projects

export type ApiProject = {
  id: string;
  name: string;
  link?: { type?: string; org?: string; repo?: string };
  targets?: { production?: { id?: string; url?: string } | null };
};

export function getProject(idOrName: string) {
  return api<ApiProject>(`/v9/projects/${encodeURIComponent(idOrName)}`);
}

export type ApiProjectDomain = {
  name: string;
  apexName: string;
  redirect?: string | null;
  gitBranch?: string | null;
  customEnvironmentId?: string | null;
  verified: boolean;
};

export async function listProjectDomains(idOrName: string) {
  const res = await api<{ domains: ApiProjectDomain[] }>(
    `/v9/projects/${encodeURIComponent(idOrName)}/domains`,
    { query: { limit: 100 } },
  );
  return res.domains;
}

export function addProjectDomain(projectId: string, name: string) {
  return api<ApiProjectDomain>(`/v10/projects/${encodeURIComponent(projectId)}/domains`, {
    method: "POST",
    body: { name },
  });
}

export function removeProjectDomain(projectId: string, name: string) {
  return api<unknown>(
    `/v9/projects/${encodeURIComponent(projectId)}/domains/${encodeURIComponent(name)}`,
    { method: "DELETE" },
  );
}

// ------------------------------------------------------------- deployments

export type ApiDeployment = {
  uid: string;
  url: string;
  created: number;
  ready?: number;
  aliasAssigned?: number | boolean | null;
  state?: string;
  readyState?: string;
  target?: string | null;
  expiration?: number | null;
  deleted?: number | boolean | null;
  softDeletedByRetention?: boolean | null;
  meta?: Record<string, string>;
  creator?: { username?: string };
};

/**
 * Lists every production deployment the API still knows about, newest first.
 * Follow every page. Never reconcile deletions against a stalled listing.
 */
export async function listProductionDeployments(projectId: string) {
  const deployments: ApiDeployment[] = [];
  let until: number | undefined;
  while (true) {
    const res = await api<{
      deployments: ApiDeployment[];
      pagination?: { next?: number | null };
    }>("/v7/deployments", {
      query: { projectId, target: "production", limit: 100, until },
    });
    deployments.push(...res.deployments);
    const next: number | null | undefined = res.pagination?.next;
    if (next === null || next === 0) return { deployments, complete: true };
    if (next === undefined || !Number.isSafeInteger(next) || next < 0 || (until !== undefined && next >= until)) {
      throw new Error(`Missing or non-advancing deployment cursor for ${projectId}.`);
    }
    until = next;
  }
}

// ------------------------------------------------------- protection bypass

const ALPHANUMERIC = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

/** A 32-character alphanumeric secret, the format the bypass API requires. */
export function newBypassSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let out = "";
  // 256 is not a multiple of 62, so reject the top values to avoid bias.
  for (let i = 0; out.length < 32; i++) {
    if (i >= bytes.length) {
      crypto.getRandomValues(bytes);
      i = 0;
    }
    if (bytes[i] < 248) out += ALPHANUMERIC[bytes[i] % 62];
  }
  return out;
}

/** Creates a dedicated Protection Bypass for Automation secret on a project. */
export async function createBypassSecret(projectId: string, note: string): Promise<string> {
  const secret = newBypassSecret();
  await api<unknown>(`/v1/projects/${encodeURIComponent(projectId)}/protection-bypass`, {
    method: "PATCH",
    body: { generate: { secret, note } },
  });
  return secret;
}

export function revokeBypassSecret(projectId: string, secret: string) {
  return api<unknown>(`/v1/projects/${encodeURIComponent(projectId)}/protection-bypass`, {
    method: "PATCH",
    body: { revoke: { secret, regenerate: false } },
  });
}

// --------------------------------------------------------------------- DNS

export type ApiDomainConfig = {
  misconfigured: boolean;
  configuredBy?: string | null;
  recommendedCNAME?: { rank: number; value: string }[];
};

export function getDomainConfig(domain: string, projectId?: string) {
  return api<ApiDomainConfig>(`/v6/domains/${encodeURIComponent(domain)}/config`, {
    query: { projectIdOrName: projectId },
  });
}

export type ApiDnsRecord = { id: string; name: string; type: string; value: string };

export async function listDnsRecords(zone: string) {
  const res = await api<{ records: ApiDnsRecord[] }>(
    `/v5/domains/${encodeURIComponent(zone)}/records`,
    { query: { limit: 100 } },
  );
  return res.records ?? [];
}

export async function createDnsRecord(
  zone: string,
  record: { name: string; type: "CNAME"; value: string; ttl?: number; comment?: string },
) {
  const res = await api<{ uid: string }>(`/v2/domains/${encodeURIComponent(zone)}/records`, {
    method: "POST",
    body: { ttl: 60, ...record },
  });
  return res.uid;
}

export function deleteDnsRecord(zone: string, recordId: string) {
  return api<unknown>(
    `/v2/domains/${encodeURIComponent(zone)}/records/${encodeURIComponent(recordId)}`,
    { method: "DELETE" },
  );
}

// ---------------------------------------------------------------- webhooks

export const WEBHOOK_EVENTS = ["deployment.promoted", "deployment.rollback", "deployment.cleanup"] as const;

export function createWebhook(url: string) {
  return api<{ id: string; secret: string }>("/v1/webhooks", {
    method: "POST",
    body: { url, events: WEBHOOK_EVENTS },
  });
}

export function deleteWebhook(id: string) {
  return api<unknown>(`/v1/webhooks/${encodeURIComponent(id)}`, { method: "DELETE" });
}

// ------------------------------------------------- one-time project setup

/** Makes the project team-only: Vercel Authentication on every deployment and domain. */
export function requireTeamLogin(projectId: string) {
  return api<unknown>(`/v9/projects/${encodeURIComponent(projectId)}`, {
    method: "PATCH",
    body: { ssoProtection: { deploymentType: "all" } },
  });
}

/** The project's existing Protection Bypass for Automation secrets. */
export async function listBypassSecrets(projectId: string): Promise<string[]> {
  const project = await api<{ protectionBypass?: Record<string, { scope?: string }> }>(
    `/v9/projects/${encodeURIComponent(projectId)}`,
  );
  return Object.entries(project.protectionBypass ?? {})
    .filter(([, meta]) => meta.scope === "automation-bypass")
    .map(([secret]) => secret);
}

export function upsertEnvVar(
  projectId: string,
  variable: { key: string; value: string; type: "plain" | "encrypted" | "sensitive"; target: string[] },
) {
  return api<unknown>(`/v10/projects/${encodeURIComponent(projectId)}/env`, {
    method: "POST",
    query: { upsert: "true" },
    body: variable,
  });
}
