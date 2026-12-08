import { describe, expect, it } from "vitest";
import {
  addEvent,
  deploymentKey,
  emptyLedger,
  intervals,
  ledgerChanged,
  mergeSnapshot,
  normalizeEvents,
  resolve,
  type Ledger,
  type SnapshotDeployment,
} from "./ledger";

const T = (n: number) => 1_000_000 + n * 1000;

function dep(letter: string, liveAt: number | null, extra: Partial<SnapshotDeployment> = {}) {
  return {
    id: `dpl_${letter}`,
    url: `proj-${letter.toLowerCase().repeat(9)}-team.vercel.app`,
    key: letter.toLowerCase().repeat(9),
    created: (liveAt ?? 0) - 50,
    sha: `${letter.toLowerCase()}00000000`,
    liveAt,
    deleted: false,
    ...extra,
  } satisfies SnapshotDeployment;
}

function build(deps: SnapshotDeployment[], now = T(100), currentProductionId?: string): Ledger {
  return mergeSnapshot(emptyLedger("prj_1"), {
    deployments: deps,
    complete: true,
    currentProductionId,
    now,
  });
}

describe("normalizeEvents", () => {
  it("sorts by time and collapses repeated reports of one promotion", () => {
    const out = normalizeEvents([
      { at: T(12), id: "b", source: "webhook" },
      { at: T(10), id: "b", source: "alias" },
      { at: T(1), id: "a", source: "alias" },
    ]);
    expect(out).toEqual([
      { at: T(1), id: "a", source: "alias" },
      { at: T(10), id: "b", source: "alias" },
    ]);
  });

  it("keeps a rollback to an earlier deployment", () => {
    const out = normalizeEvents([
      { at: T(1), id: "a", source: "alias" },
      { at: T(10), id: "b", source: "alias" },
      { at: T(20), id: "a", source: "webhook" },
    ]);
    expect(out.map((e) => e.id)).toEqual(["a", "b", "a"]);
  });
});

describe("mergeSnapshot and intervals", () => {
  it("builds contiguous intervals from alias times", () => {
    const ledger = build([dep("C", T(30)), dep("A", T(10)), dep("B", T(20))]);
    expect(intervals(ledger).map((i) => [i.dep.id, i.from, i.to])).toEqual([
      ["dpl_A", T(10), T(20)],
      ["dpl_B", T(20), T(30)],
      ["dpl_C", T(30), null],
    ]);
  });

  it("ignores deployments that never got the production alias", () => {
    const ledger = build([dep("A", T(10)), dep("S", null)]);
    expect(intervals(ledger).map((i) => i.dep.id)).toEqual(["dpl_A"]);
    expect(ledger.deployments.dpl_S).toBeDefined();
  });

  it("records an observed event when production is not the newest deployment", () => {
    // B was promoted last, but the project says A is live: someone rolled back.
    const ledger = build([dep("A", T(10)), dep("B", T(20))], T(50), "dpl_A");
    expect(intervals(ledger).map((i) => [i.dep.id, i.from, i.to])).toEqual([
      ["dpl_A", T(10), T(20)],
      ["dpl_B", T(20), T(50)],
      ["dpl_A", T(50), null],
    ]);
    expect(ledger.events[2].source).toBe("observed");
  });

  it("does not add an observed event when production matches", () => {
    const ledger = build([dep("A", T(10)), dep("B", T(20))], T(50), "dpl_B");
    expect(ledger.events).toHaveLength(2);
  });

  it("keeps an earlier interval when the API later reports a new alias time", () => {
    let ledger = build([dep("A", T(10)), dep("B", T(20))]);
    // A is promoted again at T(40); the API now reports only the new alias time.
    ledger = mergeSnapshot(ledger, {
      deployments: [dep("A", T(40)), dep("B", T(20))],
      complete: true,
      now: T(60),
    });
    expect(intervals(ledger).map((i) => [i.dep.id, i.from])).toEqual([
      ["dpl_A", T(10)],
      ["dpl_B", T(20)],
      ["dpl_A", T(40)],
    ]);
  });

  it("marks deployments missing from a complete snapshot as deleted", () => {
    let ledger = build([dep("A", T(10)), dep("B", T(20))]);
    ledger = mergeSnapshot(ledger, { deployments: [dep("B", T(20))], complete: true, now: T(70) });
    expect(ledger.deployments.dpl_A.deletedAt).toBe(T(70));
    expect(ledger.deployments.dpl_B.deletedAt).toBeUndefined();
    // The interval is still there: that is what makes a tombstone possible.
    expect(intervals(ledger).map((i) => i.dep.id)).toEqual(["dpl_A", "dpl_B"]);
  });

  it("does not mark anything deleted from an incomplete snapshot", () => {
    let ledger = build([dep("A", T(10)), dep("B", T(20))]);
    ledger = mergeSnapshot(ledger, { deployments: [dep("B", T(20))], complete: false, now: T(70) });
    expect(ledger.deployments.dpl_A.deletedAt).toBeUndefined();
  });

  it("keeps the first deletion time and clears it after a restore", () => {
    let ledger = build([dep("A", T(10)), dep("B", T(20))]);
    ledger = mergeSnapshot(ledger, { deployments: [dep("B", T(20))], complete: true, now: T(70) });
    ledger = mergeSnapshot(ledger, { deployments: [dep("B", T(20))], complete: true, now: T(80) });
    expect(ledger.deployments.dpl_A.deletedAt).toBe(T(70));
    ledger = mergeSnapshot(ledger, {
      deployments: [dep("A", T(10)), dep("B", T(20))],
      complete: true,
      now: T(90),
    });
    expect(ledger.deployments.dpl_A.deletedAt).toBeUndefined();
  });

  it("honours a deleted flag from the API", () => {
    const ledger = build([dep("A", T(10), { deleted: true }), dep("B", T(20))], T(33));
    expect(ledger.deployments.dpl_A.deletedAt).toBe(T(33));
  });

  it("is idempotent", () => {
    const deps = [dep("A", T(10)), dep("B", T(20))];
    const once = build(deps);
    const twice = mergeSnapshot(once, { deployments: deps, complete: true, now: T(200) });
    expect(ledgerChanged(once, twice)).toBe(false);
  });
});

describe("addEvent", () => {
  it("lets a webhook record a rollback the deployments list cannot show", () => {
    let ledger = build([dep("A", T(10)), dep("B", T(20))]);
    ledger = addEvent(ledger, { at: T(45), id: "dpl_A", source: "webhook" });
    expect(intervals(ledger).map((i) => [i.dep.id, i.from, i.to])).toEqual([
      ["dpl_A", T(10), T(20)],
      ["dpl_B", T(20), T(45)],
      ["dpl_A", T(45), null],
    ]);
  });
});

describe("resolve", () => {
  const ledger = build([dep("A", T(10)), dep("B", T(20)), dep("C", T(30))]);

  it("finds what was live at an instant, with its neighbours", () => {
    const r = resolve(ledger, { kind: "at", t: T(25) });
    expect(r.status).toBe("live");
    if (r.status !== "live") throw new Error("unreachable");
    expect(r.dep.id).toBe("dpl_B");
    expect([r.from, r.to]).toEqual([T(20), T(30)]);
    expect(r.prev?.dep.id).toBe("dpl_A");
    expect(r.next?.dep.id).toBe("dpl_C");
  });

  it("treats the boundary instant as the new deployment", () => {
    const r = resolve(ledger, { kind: "at", t: T(20) });
    expect(r.status === "live" && r.dep.id).toBe("dpl_B");
  });

  it("resolves the present to the last deployment with no end", () => {
    const r = resolve(ledger, { kind: "at", t: T(999) });
    if (r.status !== "live") throw new Error("unreachable");
    expect(r.dep.id).toBe("dpl_C");
    expect(r.to).toBeNull();
    expect(r.next).toBeUndefined();
  });

  it("reports times before recorded history", () => {
    const r = resolve(ledger, { kind: "at", t: T(5) });
    expect(r.status).toBe("before");
    expect(r.status === "before" && r.earliest?.dep.id).toBe("dpl_A");
  });

  it("resolves by deployment key, lowercased id and commit prefix", () => {
    const byKey = resolve(ledger, { kind: "dpl", key: "bbbbbbbbb" });
    expect(byKey.status === "live" && byKey.dep.id).toBe("dpl_B");
    const byId = resolve(ledger, { kind: "dpl", key: "b" });
    expect(byId.status === "live" && byId.dep.id).toBe("dpl_B");
    const bySha = resolve(ledger, { kind: "sha", prefix: "c000" });
    expect(bySha.status === "live" && bySha.dep.id).toBe("dpl_C");
  });

  it("resolves latest", () => {
    const r = resolve(ledger, { kind: "latest" });
    expect(r.status === "live" && r.dep.id).toBe("dpl_C");
  });

  it("returns unknown for an unknown deployment or an empty ledger", () => {
    expect(resolve(ledger, { kind: "dpl", key: "zzzzzzzzz" }).status).toBe("unknown");
    expect(resolve(emptyLedger("p"), { kind: "latest" }).status).toBe("unknown");
    expect(resolve(emptyLedger("p"), { kind: "at", t: T(1) }).status).toBe("unknown");
  });

  it("returns a tombstone for a deleted deployment, keeping its interval", () => {
    const gone = mergeSnapshot(ledger, {
      deployments: [dep("B", T(20)), dep("C", T(30))],
      complete: true,
      now: T(500),
    });
    const r = resolve(gone, { kind: "at", t: T(15) });
    expect(r.status).toBe("deleted");
    if (r.status !== "deleted") throw new Error("unreachable");
    expect(r.dep.id).toBe("dpl_A");
    expect(r.dep.deletedAt).toBe(T(500));
    expect([r.from, r.to]).toEqual([T(10), T(20)]);
    expect(r.next?.dep.id).toBe("dpl_B");
  });

  it("resolves a deployment that never served production, without an interval", () => {
    const withStaged = build([dep("A", T(10)), dep("S", null)]);
    const r = resolve(withStaged, { kind: "dpl", key: "sssssssss" });
    if (r.status !== "live") throw new Error("unreachable");
    expect(r.dep.id).toBe("dpl_S");
    expect(r.from).toBeUndefined();
  });

  it("prefers the most recent interval for a deployment that was live twice", () => {
    const rolled = addEvent(ledger, { at: T(45), id: "dpl_A", source: "webhook" });
    const r = resolve(rolled, { kind: "dpl", key: "aaaaaaaaa" });
    expect(r.status === "live" && r.from).toBe(T(45));
  });
});

describe("deploymentKey", () => {
  it("extracts the random segment of a generated hostname", () => {
    expect(deploymentKey("dpl_X", "gonzo-kyppdhqrj-zilphona.vercel.app", "gonzo")).toBe("kyppdhqrj");
  });

  it("handles hyphenated project names", () => {
    expect(
      deploymentKey("dpl_X", "mascot-origins-ab12cd34e-zilphona.vercel.app", "mascot-origins"),
    ).toBe("ab12cd34e");
  });

  it("still finds the key when the project was renamed after the deployment", () => {
    expect(deploymentKey("dpl_X", "patch-hoxns8qp1-zilphona.vercel.app", "gonzo")).toBe("hoxns8qp1");
    expect(deploymentKey("dpl_X", "old-name-hoxns8qp1-my-team.vercel.app", "gonzo")).toBe("hoxns8qp1");
  });

  it("falls back to the lowercased id when the hostname does not match", () => {
    expect(deploymentKey("dpl_AbC123", "something-else.example.com", "gonzo")).toBe("abc123");
  });
});
