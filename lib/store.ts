/**
 * Persistence in a private Vercel Blob store: one registry file and one small
 * ledger file per tracked project. Nothing here holds page content.
 */

import { BlobError, BlobPreconditionFailedError, get, put } from "@vercel/blob";
import { casUpdate, strongEtag, type CasBackend, type Versioned } from "./cas";
import { emptyLedger, ledgerChanged, type Ledger } from "./ledger";

export type TrackedProject = {
  id: string;
  name: string;
  /** The host visitors use for production, `gonzo.phil.bingo`. */
  host: string;
  /**
   * The project's label in hostnames on the shared domain:
   * `<when>--<slug>.<shared domain>`. Absent until a shared domain is set up.
   */
  slug?: string;
  /**
   * The next four are set only for a project that also has hostnames under
   * its own domain, `<when>.wayback.gonzo.phil.bingo`. See `address.ts`.
   */
  /** Everything after the "when" label and its dot, `wayback.gonzo.phil.bingo`. */
  suffix?: string;
  /** The wildcard attached to the Wayback project, `*.wayback.gonzo.phil.bingo`. */
  domain?: string;
  /** The DNS zone that wildcard lives in, `phil.bingo`. */
  zone?: string;
  /** The DNS record Wayback created for it, if it had to create one. */
  dnsRecordId?: string;
  /** Protection Bypass for Automation secret created for Wayback on that project. */
  bypassSecret: string;
  repoUrl?: string;
  /** Off by default: only GET and HEAD are proxied to old deployments. */
  allowWrites?: boolean;
  addedAt: number;
};

/** The one domain whose wildcard serves every project's dated hostnames. */
export type HostDomain = {
  /** `wayback.example`. Hostnames are `<when>--<slug>.wayback.example`. */
  domain: string;
  /** The DNS zone it lives in. */
  zone: string;
  /** The DNS record Wayback created for the wildcard, if it had to create one. */
  dnsRecordId?: string;
};

export type Registry = {
  version: 1;
  projects: TrackedProject[];
  hostDomain?: HostDomain;
  webhook?: { id: string; secret: string; url: string };
};

const REGISTRY_PATH = "registry.json";
const ledgerPath = (projectId: string) => `ledgers/${projectId}.json`;

/** How long a function instance trusts its in-memory copy. */
const TTL_MS = 30_000;
const cache = new Map<string, { value: unknown; expires: number }>();

/** Reads from origin storage, so a write made a moment ago is visible. */
async function readVersioned<T>(path: string): Promise<Versioned<T | null>> {
  const result = await get(path, { access: "private", useCache: false });
  if (!result || result.statusCode !== 200) return { value: null, etag: null };
  const value = JSON.parse(await new Response(result.stream).text()) as T;
  return { value, etag: strongEtag(result.blob.etag) };
}

async function readJson<T>(path: string, fresh: boolean): Promise<T | null> {
  const hit = cache.get(path);
  if (!fresh && hit && hit.expires > Date.now()) return hit.value as T | null;
  const { value } = await readVersioned<T>(path);
  cache.set(path, { value, expires: Date.now() + TTL_MS });
  return value;
}

/** Blob refuses a write whose `ifMatch` is stale, or a create of a file that now exists. */
function isWriteConflict(error: unknown): boolean {
  if (error instanceof BlobPreconditionFailedError) return true;
  return error instanceof BlobError && /already exists/i.test(error.message);
}

/**
 * The only way anything is written. Reads the file, applies `mutate` and writes
 * the result on the condition that the file has not changed since the read. If
 * another writer got there first, `mutate` runs again on the newer version, so
 * two writers can never overwrite each other. See `cas.ts`.
 */
async function updateJson<T>(
  path: string,
  empty: () => T,
  mutate: (current: T) => T | undefined,
): Promise<{ value: T; written: boolean }> {
  const backend: CasBackend<T> = {
    async read() {
      const { value, etag } = await readVersioned<T>(path);
      return { value: value ?? empty(), etag };
    },
    async write(value, etag) {
      await put(path, JSON.stringify(value), {
        access: "private",
        addRandomSuffix: false,
        contentType: "application/json",
        cacheControlMaxAge: 60,
        // An existing file is replaced only if it is still the version that was
        // read. A new file is created only if nobody else has created it.
        ...(etag === null ? { allowOverwrite: false } : { ifMatch: etag }),
      });
    },
    isConflict: isWriteConflict,
  };
  const result = await casUpdate(backend, mutate);
  cache.set(path, { value: result.value, expires: Date.now() + TTL_MS });
  return result;
}

export async function getRegistry(opts: { fresh?: boolean } = {}): Promise<Registry> {
  const stored = await readJson<Registry>(REGISTRY_PATH, opts.fresh ?? false);
  return stored ?? { version: 1, projects: [] };
}

/**
 * Changes the registry. `change` edits the registry it is given in place. It
 * can run more than once, so it must not do anything else.
 */
export async function updateRegistry(change: (registry: Registry) => void): Promise<Registry> {
  const { value } = await updateJson<Registry>(
    REGISTRY_PATH,
    () => ({ version: 1, projects: [] }),
    (registry) => {
      change(registry);
      return registry;
    },
  );
  return value;
}

export async function getLedger(projectId: string, opts: { fresh?: boolean } = {}): Promise<Ledger> {
  const stored = await readJson<Ledger>(ledgerPath(projectId), opts.fresh ?? false);
  return stored ?? emptyLedger(projectId);
}

/**
 * Changes a project's ledger. `change` returns the next ledger from the stored
 * one and must be pure, because it runs again if another writer saved first.
 * Nothing is written if the result is the same history.
 */
export async function updateLedger(
  projectId: string,
  change: (stored: Ledger) => Ledger,
  now: number = Date.now(),
): Promise<{ ledger: Ledger; changed: boolean }> {
  const { value, written } = await updateJson<Ledger>(
    ledgerPath(projectId),
    () => emptyLedger(projectId),
    (stored) => {
      const next = change(stored);
      return ledgerChanged(stored, next) ? { ...next, updatedAt: now } : undefined;
    },
  );
  return { ledger: value, changed: written };
}

export function findProjectBySuffix(registry: Registry, suffix: string) {
  return registry.projects.find((p) => p.suffix === suffix);
}

export function findProject(registry: Registry, idOrName: string) {
  return registry.projects.find((p) => p.id === idOrName || p.name === idOrName);
}
