import { describe, expect, it } from "vitest";
import { CasConflictError, casUpdate, strongEtag, type CasBackend } from "./cas";

class Conflict extends Error {}

/** An in-memory file with the same rule as Blob's `ifMatch`: stale writes are refused. */
function memoryFile<T>(initial: T | null, empty: T) {
  let stored = initial === null ? null : JSON.stringify(initial);
  let version = initial === null ? 0 : 1;
  let writes = 0;
  const backend: CasBackend<T> = {
    async read() {
      return stored === null
        ? { value: structuredClone(empty), etag: null }
        : { value: JSON.parse(stored) as T, etag: String(version) };
    },
    async write(value, etag) {
      const currentEtag = stored === null ? null : String(version);
      if (etag !== currentEtag) throw new Conflict();
      stored = JSON.stringify(value);
      version += 1;
      writes += 1;
    },
    isConflict: (error) => error instanceof Conflict,
  };
  return {
    backend,
    get value() {
      return stored === null ? null : (JSON.parse(stored) as T);
    },
    get writes() {
      return writes;
    },
  };
}

const noDelay = { delay: async () => {} };

describe("casUpdate", () => {
  it("creates a file that does not exist yet", async () => {
    const file = memoryFile<string[]>(null, []);
    const result = await casUpdate(file.backend, (list) => [...list, "a"], noDelay);
    expect(result).toEqual({ value: ["a"], written: true });
    expect(file.value).toEqual(["a"]);
  });

  it("does not write when the update changes nothing", async () => {
    const file = memoryFile<string[]>(["a"], []);
    const result = await casUpdate(file.backend, () => undefined, noDelay);
    expect(result.written).toBe(false);
    expect(file.writes).toBe(0);
  });

  it("keeps every update when many writers race on one file", async () => {
    const file = memoryFile<string[]>(["start"], []);
    const writers = Array.from({ length: 12 }, (_, i) => `event-${i}`);
    await Promise.all(
      writers.map((name) => casUpdate(file.backend, (list) => [...list, name], { attempts: 50, ...noDelay })),
    );
    // Without the version check the last writer would win and 11 events would be lost.
    expect([...(file.value ?? [])].sort()).toEqual(["start", ...writers].sort());
    expect(file.writes).toBe(12);
  });

  it("keeps both writers when two race to create the file", async () => {
    const file = memoryFile<string[]>(null, []);
    await Promise.all([
      casUpdate(file.backend, (list) => [...list, "a"], noDelay),
      casUpdate(file.backend, (list) => [...list, "b"], noDelay),
    ]);
    expect([...(file.value ?? [])].sort()).toEqual(["a", "b"]);
  });

  it("re-applies the update to the newer version after a conflict", async () => {
    const file = memoryFile<number[]>([1], []);
    const seen: number[][] = [];
    let interfered = false;
    const racing: CasBackend<number[]> = {
      ...file.backend,
      async write(value, etag) {
        if (!interfered) {
          interfered = true;
          // Another writer gets in between this writer's read and its write.
          await file.backend.write([1, 2], etag);
        }
        return file.backend.write(value, etag);
      },
    };
    await casUpdate(racing, (list) => (seen.push(list), [...list, 3]), noDelay);
    expect(seen).toEqual([[1], [1, 2]]);
    expect(file.value).toEqual([1, 2, 3]);
  });

  it("gives up with a clear error if the file never stops changing", async () => {
    const backend: CasBackend<number> = {
      read: async () => ({ value: 0, etag: "x" }),
      write: async () => {
        throw new Conflict();
      },
      isConflict: (error) => error instanceof Conflict,
    };
    await expect(casUpdate(backend, (n) => n + 1, { attempts: 3, ...noDelay })).rejects.toBeInstanceOf(
      CasConflictError,
    );
  });

  it("does not retry errors that are not conflicts", async () => {
    let reads = 0;
    const backend: CasBackend<number> = {
      read: async () => ((reads += 1), { value: 0, etag: "x" }),
      write: async () => {
        throw new Error("storage is down");
      },
      isConflict: () => false,
    };
    await expect(casUpdate(backend, (n) => n + 1, noDelay)).rejects.toThrow("storage is down");
    expect(reads).toBe(1);
  });
});

describe("strongEtag", () => {
  it("removes the weak marker a compressed read adds, and leaves a strong ETag alone", () => {
    // Both forms as Vercel Blob returned them for one 12 KB ledger: `get` and `head`.
    expect(strongEtag('W/"3849d8391cc8d921662d6e6153bc9bec"')).toBe('"3849d8391cc8d921662d6e6153bc9bec"');
    expect(strongEtag('"3849d8391cc8d921662d6e6153bc9bec"')).toBe('"3849d8391cc8d921662d6e6153bc9bec"');
  });
});
