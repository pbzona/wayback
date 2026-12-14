import { describe, expect, it } from "vitest";
import { normalizeDomain, slugFor, tailsFor } from "./address";
import { labelForInterval, parseWhen, splitWaybackHost } from "./when";

describe("tailsFor", () => {
  it("prefers the shared domain and lists the project's own domain second", () => {
    const both = { slug: "gonzo", suffix: "wayback.gonzo.phil.bingo" };
    expect(tailsFor(both, "wayback.example")).toEqual(["--gonzo.wayback.example", ".wayback.gonzo.phil.bingo"]);
    expect(tailsFor({ slug: "gonzo" }, "wayback.example")).toEqual(["--gonzo.wayback.example"]);
  });

  it("has only the own-domain form until a shared domain is set up", () => {
    expect(tailsFor({ slug: "gonzo", suffix: "wayback.gonzo.phil.bingo" }, undefined)).toEqual([
      ".wayback.gonzo.phil.bingo",
    ]);
    expect(tailsFor({ slug: "gonzo" }, undefined)).toEqual([]);
  });

  it("produces hostnames that parse back to the same label and project", () => {
    const [shared, own] = tailsFor({ slug: "gonzo", suffix: "wayback.gonzo.phil.bingo" }, "wayback.example");
    expect(splitWaybackHost(`2026-12-01t1432${shared}`, "wayback.example")).toMatchObject({
      form: "shared",
      label: "2026-12-01t1432",
      slug: "gonzo",
      tail: shared,
    });
    expect(splitWaybackHost(`2026-12-01t1432${own}`, "wayback.example")).toMatchObject({
      form: "own",
      label: "2026-12-01t1432",
      suffix: "wayback.gonzo.phil.bingo",
      tail: own,
    });
  });
});

describe("slugFor", () => {
  it("keeps a simple project name as it is", () => {
    expect(slugFor("gonzo")).toBe("gonzo");
    expect(slugFor("mascot-origins")).toBe("mascot-origins");
  });

  it("uses only what a DNS label allows, and never the `--` separator", () => {
    expect(slugFor("My_App.v2")).toBe("my-app-v2");
    expect(slugFor("a--b")).toBe("a-b");
    expect(slugFor("--edge--")).toBe("edge");
    expect(slugFor("___")).toBe("project");
  });

  it("leaves room in the DNS label for the longest time Wayback writes", () => {
    const slug = slugFor("x".repeat(100));
    const longest = labelForInterval(Date.UTC(2026, 11, 1, 14, 32, 5, 250), Date.UTC(2026, 11, 1, 14, 32, 5, 550));
    expect(parseWhen(longest, Date.UTC(2027, 0, 1))).not.toBeNull();
    expect(`${longest}--${slug}`.length).toBeLessThanOrEqual(63);
  });

  it("gives two projects different labels", () => {
    expect(slugFor("my.app", ["my-app"])).toBe("my-app-2");
    expect(slugFor("my.app", ["my-app", "my-app-2"])).toBe("my-app-3");
    const long = slugFor("x".repeat(100));
    const second = slugFor("x".repeat(100), [long]);
    expect(second).not.toBe(long);
    expect(second.length).toBeLessThanOrEqual(40);
  });
});

describe("normalizeDomain", () => {
  it("accepts a domain however it is typed", () => {
    for (const raw of ["wayback.example", "Wayback.Example", "https://wayback.example/", "*.wayback.example", " wayback.example. "]) {
      expect(normalizeDomain(raw), raw).toBe("wayback.example");
    }
    expect(normalizeDomain("time.wayback.example.com")).toBe("time.wayback.example.com");
  });

  it("rejects what is not a domain", () => {
    for (const raw of ["", "localhost", "wayback_example.com", "-bad.example", "a b.example"]) {
      expect(normalizeDomain(raw), raw).toBeNull();
    }
  });
});
