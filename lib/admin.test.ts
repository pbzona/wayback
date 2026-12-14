import { describe, expect, it } from "vitest";
import { fromOtherOrigin } from "./admin";

const UI = "wayback.example";
const request = (headers: Record<string, string>) =>
  new Request(`https://${UI}/api/projects`, { method: "POST", headers: { host: UI, ...headers } });

describe("fromOtherOrigin", () => {
  it("accepts the UI's own requests", () => {
    expect(fromOtherOrigin(request({ origin: `https://${UI}`, "sec-fetch-site": "same-origin" }))).toBe(false);
    expect(fromOtherOrigin(request({ origin: `https://${UI}` }))).toBe(false);
  });

  it("accepts requests that did not come from a page, such as the CLI", () => {
    expect(fromOtherOrigin(request({}))).toBe(false);
  });

  it("rejects an old page on the shared domain, which is the same site as the UI", () => {
    const oldPage = `https://2026-12-01--gonzo.${UI}`;
    expect(fromOtherOrigin(request({ origin: oldPage, "sec-fetch-site": "same-site" }))).toBe(true);
    // Even if the browser sends no fetch metadata, the origin gives it away.
    expect(fromOtherOrigin(request({ origin: oldPage }))).toBe(true);
    // And a form post that hides its origin is still marked by the browser.
    expect(fromOtherOrigin(request({ "sec-fetch-site": "same-site" }))).toBe(true);
  });

  it("rejects other sites and origins it cannot read", () => {
    expect(fromOtherOrigin(request({ origin: "https://evil.example", "sec-fetch-site": "cross-site" }))).toBe(true);
    expect(fromOtherOrigin(request({ origin: "null" }))).toBe(true);
  });

  it("compares against the host the visitor used, behind a proxy", () => {
    const proxied = new Request("https://internal/api/projects", {
      method: "POST",
      headers: { host: "internal", "x-forwarded-host": UI, origin: `https://${UI}` },
    });
    expect(fromOtherOrigin(proxied)).toBe(false);
  });
});
