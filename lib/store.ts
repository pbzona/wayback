/**
 * Persistence in a private Vercel Blob store: one registry file and one small
 * ledger file per tracked project. Nothing here holds page content.
 */

import { get, put } from "@vercel/blob";
import { emptyLedger, type Ledger } from "./ledger";

export type TrackedProject = {
  id: string;
  name: string;
  /** The project's own production host, `gonzo.phil.bingo`. */
  host: string;
  /** Everything after the "when" label, `wayback.gonzo.phil.bingo`. */
  suffix: string;
  /** The wildcard attached to the Wayback project, `*.wayback.gonzo.phil.bingo`. */
  domain: string;
  /** The DNS zone the wildcard lives in, `phil.bingo`. */
  zone: string;
  /** The DNS record Wayback created, if it had to create one. */
  dnsRecordId?: string;
  /** Protection Bypass for Automation secret created for Wayback on that project. */
  bypassSecret: string;
  repoUrl?: string;
  /** Off by default: only GET and HEAD are proxied to old deployments. */
  allowWrites?: boolean;
  addedAt: number;
};

export type Registry = {
  version: 1;
  projects: TrackedProject[];
  webhook?: { id: string; secret: string; url: string };
};

const REGISTRY_PATH = "registry.json";
const ledgerPath = (projectId: string) => `ledgers/${projectId}.json`;

/** How long a function instance trusts its in-memory copy. */
const TTL_MS = 30_000;
const cache = new Map<string, { value: unknown; expires: number }>();

async function readJson<T>(path: string, fresh: boolean): Promise<T | null> {
  const hit = cache.get(path);
  if (!fresh && hit && hit.expires > Date.now()) return hit.value as T | null;

  // useCache: false reads from origin storage, so a write is visible at once.
  const result = await get(path, { access: "private", useCache: false });
  let value: T | null = null;
  if (result && result.statusCode === 200) {
    value = JSON.parse(await new Response(result.stream).text()) as T;
  }
  cache.set(path, { value, expires: Date.now() + TTL_MS });
  return value;
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await put(path, JSON.stringify(value), {
    access: "private",
    allowOverwrite: true,
    addRandomSuffix: false,
    contentType: "application/json",
    cacheControlMaxAge: 60,
  });
  cache.set(path, { value, expires: Date.now() + TTL_MS });
}

export async function getRegistry(opts: { fresh?: boolean } = {}): Promise<Registry> {
  const stored = await readJson<Registry>(REGISTRY_PATH, opts.fresh ?? false);
  return stored ?? { version: 1, projects: [] };
}

export function saveRegistry(registry: Registry): Promise<void> {
  return writeJson(REGISTRY_PATH, registry);
}

export async function getLedger(projectId: string, opts: { fresh?: boolean } = {}): Promise<Ledger> {
  const stored = await readJson<Ledger>(ledgerPath(projectId), opts.fresh ?? false);
  return stored ?? emptyLedger(projectId);
}

export function saveLedger(ledger: Ledger): Promise<void> {
  return writeJson(ledgerPath(ledger.projectId), ledger);
}

export function findProjectBySuffix(registry: Registry, suffix: string) {
  return registry.projects.find((p) => p.suffix === suffix);
}

export function findProject(registry: Registry, idOrName: string) {
  return registry.projects.find((p) => p.id === idOrName || p.name === idOrName);
}
