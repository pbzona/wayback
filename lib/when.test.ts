import { describe, expect, it } from "vitest";
import {
  isRelative,
  labelForInstant,
  labelForInterval,
  labelForMoment,
  looksLikeWaybackHost,
  parseWhen,
  splitWaybackHost,
} from "./when";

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

  it("parses milliseconds, for a change that cannot be named to the second", () => {
    expect(parseWhen("2026-12-01t143205123", NOW)).toEqual({
      kind: "at",
      t: Date.UTC(2026, 11, 1, 14, 32, 5, 123),
    });
    // Seven or eight digits after the t are neither seconds nor milliseconds.
    expect(parseWhen("2026-12-01t1432051", NOW)).toBeNull();
    expect(parseWhen("2026-12-01t14320512", NOW)).toBeNull();
  });

  it("never resolves a date or time to later than now, and marks it relative", () => {
    // Today is not over, so today's date means "now" and will mean something else later.
    expect(parseWhen("2026-12-08", NOW)).toEqual({ kind: "at", t: NOW, relative: true });
    expect(parseWhen("2026-12-08t1800", NOW)).toEqual({ kind: "at", t: NOW, relative: true });
    expect(parseWhen("2027-01-01", NOW)).toEqual({ kind: "at", t: NOW, relative: true });
  });

  it("parses relative labels", () => {
    expect(parseWhen("7d-ago", NOW)).toEqual({ kind: "at", t: NOW - 7 * 86_400_000, relative: true });
    expect(parseWhen("90m-ago", NOW)).toEqual({ kind: "at", t: NOW - 90 * 60_000, relative: true });
    expect(parseWhen("2w-ago", NOW)).toEqual({ kind: "at", t: NOW - 14 * 86_400_000, relative: true });
    expect(parseWhen("3h-ago", NOW)).toEqual({ kind: "at", t: NOW - 3 * 3_600_000, relative: true });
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

describe("isRelative", () => {
  it("is true only for labels whose meaning depends on when they are read", () => {
    const relative = ["latest", "now", "7d-ago", "5m-ago", "2026-12-08", "2026-12-08t1800"];
    const fixed = ["2026-12-01", "2026-12-01t1432", "2026-12-08t1159", "dpl-kyppdhqrj", "sha-ad108fe"];
    for (const label of relative) expect(isRelative(parseWhen(label, NOW)!), label).toBe(true);
    for (const label of fixed) expect(isRelative(parseWhen(label, NOW)!), label).toBe(false);
  });
});

describe("labelForInterval", () => {
  const at = (label: string) => {
    const when = parseWhen(label, NOW);
    if (when?.kind !== "at") throw new Error(`not a time: ${label}`);
    return when.t;
  };

  it("names a stretch by the first whole second it was live", () => {
    const from = Date.UTC(2026, 11, 1, 14, 32, 5, 250);
    const label = labelForInterval(from, from + 60_000);
    expect(label).toBe("2026-12-01t143206");
    // Rounding down would name the previous deployment's last second.
    expect(at(label)).toBeGreaterThanOrEqual(from);
    expect(at(label)).toBeLessThan(from + 60_000);
  });

  it("uses the short form on a whole minute, and works for the stretch that is still live", () => {
    expect(labelForInterval(Date.UTC(2026, 11, 1, 14, 32, 0), null)).toBe("2026-12-01t1432");
    expect(labelForInterval(Date.UTC(2026, 11, 1, 14, 32, 0, 1), null)).toBe("2026-12-01t143201");
  });

  it("falls back to milliseconds for a stretch that began and ended inside one second", () => {
    const from = Date.UTC(2026, 11, 1, 14, 32, 5, 250);
    const to = from + 300;
    const label = labelForInterval(from, to);
    expect(label).toBe("2026-12-01t143205250");
    expect(at(label)).toBe(from);
  });
});

describe("splitWaybackHost", () => {
  it("splits a hostname under a project's own domain", () => {
    expect(splitWaybackHost("2026-12-01t1432.wayback.gonzo.phil.bingo")).toEqual({
      form: "own",
      label: "2026-12-01t1432",
      projectHost: "gonzo.phil.bingo",
      suffix: "wayback.gonzo.phil.bingo",
      tail: ".wayback.gonzo.phil.bingo",
    });
  });

  it("lowercases and strips a port", () => {
    expect(splitWaybackHost("Latest.Wayback.Phil.Bingo:3000")).toEqual({
      form: "own",
      label: "latest",
      projectHost: "phil.bingo",
      suffix: "wayback.phil.bingo",
      tail: ".wayback.phil.bingo",
    });
  });

  it("splits a hostname on the shared domain at the first double hyphen", () => {
    expect(splitWaybackHost("2026-12-01t1432--gonzo.wayback.example", "wayback.example")).toEqual({
      form: "shared",
      label: "2026-12-01t1432",
      slug: "gonzo",
      tail: "--gonzo.wayback.example",
    });
    // Labels and project names both contain single hyphens.
    expect(splitWaybackHost("7d-ago--mascot-origins.wayback.example:443", "wayback.example")).toMatchObject({
      label: "7d-ago",
      slug: "mascot-origins",
    });
    expect(splitWaybackHost("DPL-Abc123xyz--Gonzo.Wayback.Example", "wayback.example")).toMatchObject({
      label: "dpl-abc123xyz",
      slug: "gonzo",
    });
  });

  it("only reads the shared form on the shared domain itself", () => {
    // No shared domain set up, or a different one.
    expect(splitWaybackHost("latest--gonzo.time.example")).toBeNull();
    expect(splitWaybackHost("latest--gonzo.time.example", "other.example")).toBeNull();
    // A preview deployment of Wayback whose branch name has a double hyphen.
    expect(splitWaybackHost("wayback-git-my--branch-team.vercel.app", "wayback.example")).toBeNull();
    // Deeper than one label, or with nothing on one side of the separator.
    expect(splitWaybackHost("latest--gonzo.extra.wayback.example", "wayback.example")).toBeNull();
    expect(splitWaybackHost("--gonzo.wayback.example", "wayback.example")).toBeNull();
    expect(splitWaybackHost("latest--.wayback.example", "wayback.example")).toBeNull();
  });

  it("ignores hosts that are not dated hostnames", () => {
    expect(splitWaybackHost("philswaybackmachine.dev", "philswaybackmachine.dev")).toBeNull();
    expect(splitWaybackHost("www.philswaybackmachine.dev", "philswaybackmachine.dev")).toBeNull();
    // A shared domain named `wayback.<something>` must not make its own hosts
    // look like addresses under a project's domain.
    expect(splitWaybackHost("www.wayback.example", "wayback.example")).toBeNull();
    expect(splitWaybackHost("wayback.example", "wayback.example")).toBeNull();
    expect(splitWaybackHost("wayback.phil.bingo")).toBeNull();
    expect(splitWaybackHost("a.b.wayback.phil.bingo")).toBeNull();
    expect(splitWaybackHost(null)).toBeNull();
  });
});

describe("looksLikeWaybackHost", () => {
  it("never says no to a hostname that splitWaybackHost accepts", () => {
    const dated = ["2026-12-01.wayback.phil.bingo", "latest--gonzo.wayback.example", "7D-AGO--Gonzo.Wayback.Example:443"];
    for (const host of dated) {
      expect(splitWaybackHost(host, "wayback.example"), host).not.toBeNull();
      expect(looksLikeWaybackHost(host), host).toBe(true);
    }
  });

  it("says no to the UI's own hosts, so they are served without reading the registry", () => {
    for (const host of ["philswaybackmachine.dev", "www.philswaybackmachine.dev", "wayback-abc123-team.vercel.app", null]) {
      expect(looksLikeWaybackHost(host), String(host)).toBe(false);
    }
  });
});
