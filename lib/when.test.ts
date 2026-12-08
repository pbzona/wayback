import { describe, expect, it } from "vitest";
import { labelForInstant, labelForMoment, parseWhen, splitWaybackHost } from "./when";

const NOW = Date.UTC(2026, 11, 8, 12, 0, 0);

describe("parseWhen", () => {
  it("parses a minute-precision UTC instant", () => {
    expect(parseWhen("2026-12-01t1432", NOW)).toEqual({
      kind: "at",
      t: Date.UTC(2026, 11, 1, 14, 32, 0),
    });
  });

  it("parses seconds, an optional z, and upper case", () => {
    const t = Date.UTC(2026, 11, 1, 14, 32, 5);
    expect(parseWhen("2026-12-01t143205", NOW)).toEqual({ kind: "at", t });
    expect(parseWhen("2026-12-01T143205Z", NOW)).toEqual({ kind: "at", t });
  });

  it("treats a bare date as the end of that UTC day", () => {
    expect(parseWhen("2026-12-01", NOW)).toEqual({
      kind: "at",
      t: Date.UTC(2026, 11, 1, 23, 59, 59, 999),
    });
  });

  it("never resolves a bare date to later than now", () => {
    expect(parseWhen("2026-12-08", NOW)).toEqual({ kind: "at", t: NOW });
  });

  it("parses relative labels", () => {
    expect(parseWhen("7d-ago", NOW)).toEqual({ kind: "at", t: NOW - 7 * 86_400_000 });
    expect(parseWhen("90m-ago", NOW)).toEqual({ kind: "at", t: NOW - 90 * 60_000 });
    expect(parseWhen("2w-ago", NOW)).toEqual({ kind: "at", t: NOW - 14 * 86_400_000 });
    expect(parseWhen("3h-ago", NOW)).toEqual({ kind: "at", t: NOW - 3 * 3_600_000 });
  });

  it("parses deployment, commit and latest labels", () => {
    expect(parseWhen("dpl-kyppdhqrj", NOW)).toEqual({ kind: "dpl", key: "kyppdhqrj" });
    expect(parseWhen("sha-ad108fe", NOW)).toEqual({ kind: "sha", prefix: "ad108fe" });
    expect(parseWhen("latest", NOW)).toEqual({ kind: "latest" });
    expect(parseWhen("now", NOW)).toEqual({ kind: "latest" });
  });

  it("rejects impossible dates and unknown labels", () => {
    expect(parseWhen("2026-02-31", NOW)).toBeNull();
    expect(parseWhen("2026-13-01", NOW)).toBeNull();
    expect(parseWhen("2026-12-01t2460", NOW)).toBeNull();
    expect(parseWhen("www", NOW)).toBeNull();
    expect(parseWhen("sha-xyz", NOW)).toBeNull();
    expect(parseWhen("", NOW)).toBeNull();
  });
});

describe("labelForInstant", () => {
  it("round-trips through parseWhen", () => {
    const t = Date.UTC(2026, 0, 5, 3, 4, 9);
    expect(labelForInstant(t)).toBe("2026-01-05t030409");
    expect(parseWhen(labelForInstant(t), NOW)).toEqual({ kind: "at", t });
  });
});

describe("labelForMoment", () => {
  it("drops the seconds on a whole minute and keeps them otherwise", () => {
    expect(labelForMoment(Date.UTC(2026, 11, 1, 14, 32, 0))).toBe("2026-12-01t1432");
    expect(labelForMoment(Date.UTC(2026, 11, 1, 14, 32, 5))).toBe("2026-12-01t143205");
    // Minute 00 with seconds must not be mistaken for a whole minute.
    expect(labelForMoment(Date.UTC(2026, 11, 1, 14, 0, 0))).toBe("2026-12-01t1400");
    expect(labelForMoment(Date.UTC(2026, 11, 1, 14, 32, 0, 0) + 10_000)).toBe("2026-12-01t143210");
  });

  it("round-trips through parseWhen in both forms", () => {
    for (const t of [Date.UTC(2026, 11, 1, 14, 32, 0), Date.UTC(2026, 11, 1, 14, 32, 5)]) {
      expect(parseWhen(labelForMoment(t), NOW)).toEqual({ kind: "at", t });
    }
  });
});

describe("splitWaybackHost", () => {
  it("splits a wayback hostname", () => {
    expect(splitWaybackHost("2026-12-01t1432.wayback.gonzo.phil.bingo")).toEqual({
      label: "2026-12-01t1432",
      projectHost: "gonzo.phil.bingo",
      suffix: "wayback.gonzo.phil.bingo",
    });
  });

  it("lowercases and strips a port", () => {
    expect(splitWaybackHost("Latest.Wayback.Phil.Bingo:3000")).toEqual({
      label: "latest",
      projectHost: "phil.bingo",
      suffix: "wayback.phil.bingo",
    });
  });

  it("ignores hosts that are not wayback hosts", () => {
    expect(splitWaybackHost("philswaybackmachine.dev")).toBeNull();
    expect(splitWaybackHost("wayback.phil.bingo")).toBeNull();
    expect(splitWaybackHost("a.b.wayback.phil.bingo")).toBeNull();
    expect(splitWaybackHost(null)).toBeNull();
  });
});
