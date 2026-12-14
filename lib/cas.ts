/**
 * Compare-and-swap updates. Several writers can change the same file at once: a
 * webhook for each of two quick promotions, a webhook and the scheduled
 * reconcile, the CLI and the web UI. Each update is therefore applied to a
 * fresh read and written only if the file is still the version that was read.
 * If it is not, the update is applied again to the newer version.
 *
 * Pure apart from the backend it is given, so it is unit tested without storage.
 */

export type Versioned<T> = {
  value: T;
  /** null when the file does not exist yet. */
  etag: string | null;
};

export type CasBackend<T> = {
  /** Reads the current version from origin storage, never from a cache. */
  read(): Promise<Versioned<T>>;
  /**
   * Writes only if the file is still at `etag`, or still absent when `etag` is
   * null. Must throw an error that `isConflict` recognises otherwise.
   */
  write(value: T, etag: string | null): Promise<void>;
  isConflict(error: unknown): boolean;
};

export type CasOptions = {
  attempts?: number;
  /** Wait before retry number `attempt` (1-based). Replaced in tests. */
  delay?: (attempt: number) => Promise<void>;
};

/**
 * The form of an ETag that a conditional write accepts. A file of about 1 KB or
 * more is read back compressed, and its ETag then arrives marked weak
 * (`W/"abc"`). The stored ETag is the unmarked `"abc"`, and a write conditional
 * on the weak form is always refused, even when nothing has changed.
 */
export function strongEtag(etag: string): string {
  return etag.replace(/^W\//, "");
}

export class CasConflictError extends Error {
  constructor(attempts: number) {
    super(`Gave up after ${attempts} conflicting writes.`);
    this.name = "CasConflictError";
  }
}

/**
 * A random wait that doubles each time, up to two seconds. Only one of several
 * simultaneous writers can win each round, so the randomness is what spreads
 * the others out instead of having them collide again together.
 */
const backoff = (attempt: number) =>
  new Promise<void>((done) => setTimeout(done, Math.random() * Math.min(2000, 50 * 2 ** attempt)));

/**
 * Applies `mutate` to the current value and saves the result. `mutate` returns
 * the next value, or undefined to leave the file alone. It can run more than
 * once, so it must depend only on its argument.
 */
export async function casUpdate<T>(
  backend: CasBackend<T>,
  mutate: (current: T) => T | undefined,
  options: CasOptions = {},
): Promise<{ value: T; written: boolean }> {
  const attempts = options.attempts ?? 16;
  const delay = options.delay ?? backoff;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    const current = await backend.read();
    const next = mutate(current.value);
    if (next === undefined) return { value: current.value, written: false };
    try {
      await backend.write(next, current.etag);
      return { value: next, written: true };
    } catch (error) {
      if (!backend.isConflict(error)) throw error;
      if (attempt < attempts) await delay(attempt);
    }
  }
  throw new CasConflictError(attempts);
}
