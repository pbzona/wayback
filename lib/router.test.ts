import { describe, expect, it, vi } from "vitest";
import { emptyLedger, mergeSnapshot, type Ledger, type SnapshotDeployment } from "./ledger";
import { injectBeforeBodyEnd, route, type RouteDeps } from "./router";
import type { Registry, TrackedProject } from "./store";
import { TOOLBAR_TAG } from "./toolbar";

const NOW = Date.UTC(2026, 11, 8, 12, 0, 0);
const DAY = 86_400_000;

const project: TrackedProject = {
  id: "prj_1",
  name: "gonzo",
  host: "gonzo.phil.bingo",
  suffix: "wayback.gonzo.phil.bingo",
  domain: "*.wayback.gonzo.phil.bingo",
  zone: "phil.bingo",
  bypassSecret: "SECRET",
  addedAt: 0,
};

function dep(letter: string, liveAt: number): SnapshotDeployment {
  return {
    id: `dpl_${letter}`,
    url: `gonzo-${letter.toLowerCase().repeat(9)}-zilphona.vercel.app`,
    key: letter.toLowerCase().repeat(9),
    created: liveAt - 60_000,
    sha: `${letter.toLowerCase()}`.repeat(40).slice(0, 40),
    message: `Commit ${letter}`,
    author: "pbzona",
    repoUrl: "https://github.com/pbzona/gonzo-agent",
    liveAt,
    deleted: false,
  };
}

// A went live 3 days ago, B 2 days ago, C 1 day ago.
const A = dep("A", NOW - 3 * DAY);
const B = dep("B", NOW - 2 * DAY);
const C = dep("C", NOW - 1 * DAY);
const fullLedger = mergeSnapshot(emptyLedger("prj_1"), { deployments: [A, B, C], complete: true, now: NOW });

function makeDeps(overrides: Partial<RouteDeps> & { ledger?: Ledger; registry?: Registry } = {}): RouteDeps {
  const { ledger = fullLedger, registry = { version: 1, projects: [project] }, ...rest } = overrides;
  return {
    getRegistry: async () => registry,
    getLedger: async () => ledger,
    fetch: vi.fn(async () => new Response("unused")) as unknown as typeof fetch,
    now: () => NOW,
    uiOrigin: "https://wayback.example",
    ...rest,
  };
}

function req(host: string, path = "/", init: { method?: string; headers?: Record<string, string> } = {}) {
  return {
    method: init.method ?? "GET",
    url: `https://${host}${path}`,
    headers: new Headers({ host, ...(init.headers ?? {}) }),
  };
}

const at = (label: string) => `${label}.wayback.gonzo.phil.bingo`;

/** What a browser sends for a static sub-resource, a fetch() call and a page load. */
const asScript = { "sec-fetch-dest": "script" };
const asFetch = { "sec-fetch-dest": "empty", accept: "*/*" };
const asPage = { "sec-fetch-dest": "document", accept: "text/html" };

// The fixed addresses of A, B and C: the moment each went live.
const A_HOST = at("2026-12-05t1200");
const B_HOST = at("2026-12-06t1200");
const C_HOST = at("2026-12-07t1200");

describe("route: which requests it handles", () => {
  it("passes through hosts that are not wayback hosts", async () => {
    expect(await route(req("philswaybackmachine.dev"), makeDeps())).toEqual({ kind: "pass" });
  });

  it("returns 404 for a wayback host with no tracked project", async () => {
    const result = await route(req("latest.wayback.other.example"), makeDeps());
    expect(result.kind === "response" && result.response.status).toBe(404);
  });

  it("returns 400 for a label it cannot parse", async () => {
    const result = await route(req(at("yesterday")), makeDeps());
    expect(result.kind === "response" && result.response.status).toBe(400);
  });
});

describe("route: rewrites", () => {
  it("rewrites a static sub-resource to the deployment that was live at that time", async () => {
    // 2.5 days ago, A was live.
    const result = await route(
      req(at("60h-ago"), "/_next/static/app.js?v=1", { headers: asScript }),
      makeDeps(),
    );
    if (result.kind !== "rewrite") throw new Error(`expected rewrite, got ${result.kind}`);
    expect(result.url).toBe(`https://${A.url}/_next/static/app.js?v=1`);
    expect(result.requestHeaders.get("x-vercel-protection-bypass")).toBe("SECRET");
    expect(result.responseHeaders["x-wayback-deployment"]).toBe("dpl_A");
  });

  it("resolves an absolute UTC time", async () => {
    const d = new Date(NOW - 1.5 * DAY);
    const p = (n: number) => String(n).padStart(2, "0");
    const label = `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}t${p(d.getUTCHours())}${p(d.getUTCMinutes())}`;
    const result = await route(req(at(label), "/app.js", { headers: asScript }), makeDeps());
    expect(result.kind === "rewrite" && result.url).toBe(`https://${B.url}/app.js`);
  });

  it("resolves a deployment key and a commit prefix", async () => {
    const asStyle = { headers: { "sec-fetch-dest": "style" } };
    const byKey = await route(req(at("dpl-bbbbbbbbb"), "/x.css", asStyle), makeDeps());
    expect(byKey.kind === "rewrite" && byKey.url).toBe(`https://${B.url}/x.css`);
    const bySha = await route(req(at("sha-cccccccc"), "/x.css", asStyle), makeDeps());
    expect(bySha.kind === "rewrite" && bySha.url).toBe(`https://${C.url}/x.css`);
  });

  it("strips cookies, authorization and platform headers, and replaces any incoming bypass", async () => {
    const result = await route(
      req(at("latest"), "/x.js", {
        headers: {
          ...asScript,
          cookie: "session=abc",
          authorization: "Bearer user-token",
          "x-vercel-protection-bypass": "WAYBACKS-OWN-SECRET",
          "x-vercel-oidc-token": "oidc",
          "x-forwarded-for": "1.2.3.4",
          "accept-language": "en",
          rsc: "1",
        },
      }),
      makeDeps(),
    );
    if (result.kind !== "rewrite") throw new Error("expected rewrite");
    const h = result.requestHeaders;
    expect(h.get("cookie")).toBeNull();
    expect(h.get("authorization")).toBeNull();
    expect(h.get("x-vercel-oidc-token")).toBeNull();
    expect(h.get("x-forwarded-for")).toBeNull();
    expect(h.get("host")).toBeNull();
    expect(h.get("x-vercel-protection-bypass")).toBe("SECRET");
    expect(h.get("accept-language")).toBe("en");
    expect(h.get("rsc")).toBe("1");
  });

  it("refuses writes with 405 and does not contact the deployment", async () => {
    const deps = makeDeps();
    const result = await route(req(at("latest"), "/api/order", { method: "POST" }), deps);
    expect(result.kind === "response" && result.response.status).toBe(405);
    expect(deps.fetch).not.toHaveBeenCalled();
  });

  it("forwards writes and cookies only when the project opts in", async () => {
    const registry: Registry = { version: 1, projects: [{ ...project, allowWrites: true }] };
    const result = await route(
      req(at("latest"), "/api/order", { method: "POST", headers: { cookie: "session=abc" } }),
      makeDeps({ registry }),
    );
    if (result.kind !== "rewrite") throw new Error("expected rewrite");
    expect(result.requestHeaders.get("cookie")).toBe("session=abc");
  });
});

describe("route: documents", () => {
  const documentHeaders = { "sec-fetch-dest": "document", accept: "text/html", cookie: "session=abc" };

  it("fetches the document with the bypass header and injects the toolbar", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response("<html><body><h1>Old</h1></body></html>", {
          headers: { "content-type": "text/html; charset=utf-8", "set-cookie": "a=b; Domain=phil.bingo" },
        }),
    );
    const result = await route(
      req(at("dpl-aaaaaaaaa"), "/pricing?x=1", { headers: documentHeaders }),
      makeDeps({ fetch: fetchMock as unknown as typeof fetch }),
    );
    if (result.kind !== "response") throw new Error("expected response");

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`https://${A.url}/pricing?x=1`);
    const sent = new Headers(init.headers);
    expect(sent.get("x-vercel-protection-bypass")).toBe("SECRET");
    expect(sent.get("cookie")).toBeNull();
    expect(init.redirect).toBe("manual");

    expect(result.response.status).toBe(200);
    expect(await result.response.text()).toBe(`<html><body><h1>Old</h1>${TOOLBAR_TAG}</body></html>`);
    expect(result.response.headers.get("set-cookie")).toBeNull();
    expect(result.response.headers.get("x-wayback-deployment")).toBe("dpl_A");
    expect(result.response.headers.get("x-robots-tag")).toContain("noindex");
  });

  it("authorizes only the toolbar elements under each CSP without replacing upstream restrictions", async () => {
    const load = async () => {
      const result = await route(req(A_HOST, "/", { headers: documentHeaders }), makeDeps({
        fetch: async () => new Response("<body></body>", { headers: {
          "content-type": "text/html",
          "content-security-policy": "default-src 'none'; script-src 'nonce-upstream' 'strict-dynamic'; frame-ancestors 'none', script-src-elem 'sha256-YWJj'",
          "content-security-policy-report-only": "script-src 'unsafe-inline'; style-src 'unsafe-inline'",
        } }),
      }));
      if (result.kind !== "response") throw new Error("expected response");
      const html = await result.response.text();
      const nonce = html.match(/nonce="([^"]+)"/)?.[1];
      expect(nonce).toHaveLength(24);
      expect(html).toContain(`src="https://${A_HOST}/_wayback/toolbar.js"`);
      const policy = result.response.headers.get("content-security-policy");
      expect(policy).toContain("frame-ancestors 'none'");
      expect(policy).toContain(`script-src-elem 'nonce-upstream' 'strict-dynamic' 'nonce-${nonce}'`);
      expect(policy).toContain(`script-src-elem 'sha256-YWJj' 'nonce-${nonce}'`);
      expect(policy).toContain(`style-src-elem 'nonce-${nonce}'`);
      expect(policy).toContain(`connect-src https://${A_HOST}/_wayback/context`);
      expect(result.response.headers.get("content-security-policy-report-only")).not.toContain("nonce-");
      return nonce;
    };
    expect(await load()).not.toBe(await load());
  });

  it("keeps redirects to the project's own host inside the same point in time", async () => {
    const fetchMock = vi.fn(
      async () => new Response(null, { status: 308, headers: { location: "https://gonzo.phil.bingo/login?next=%2F" } }),
    );
    const result = await route(
      req(at("dpl-aaaaaaaaa"), "/", { headers: documentHeaders }),
      makeDeps({ fetch: fetchMock as unknown as typeof fetch }),
    );
    if (result.kind !== "response") throw new Error("expected response");
    expect(result.response.status).toBe(308);
    expect(result.response.headers.get("location")).toBe(`https://${at("dpl-aaaaaaaaa")}/login?next=%2F`);
  });

  it("leaves redirects to other sites alone", async () => {
    const fetchMock = vi.fn(
      async () => new Response(null, { status: 302, headers: { location: "https://accounts.example.com/sso" } }),
    );
    const result = await route(
      req(C_HOST, "/", { headers: documentHeaders }),
      makeDeps({ fetch: fetchMock as unknown as typeof fetch }),
    );
    expect(result.kind === "response" && result.response.headers.get("location")).toBe(
      "https://accounts.example.com/sso",
    );
  });

  it("does not inject into non-HTML documents", async () => {
    const fetchMock = vi.fn(
      async () => new Response('{"ok":true}', { headers: { "content-type": "application/json" } }),
    );
    const result = await route(
      req(C_HOST, "/data.json", { headers: documentHeaders }),
      makeDeps({ fetch: fetchMock as unknown as typeof fetch }),
    );
    expect(result.kind === "response" && (await result.response.text())).toBe('{"ok":true}');
  });

  it("shows a tombstone when Vercel says the deployment is gone but the ledger has not caught up", async () => {
    const fetchMock = vi.fn(
      async () => new Response("gone", { status: 404, headers: { "x-vercel-error": "DEPLOYMENT_NOT_FOUND" } }),
    );
    const result = await route(
      req(at("dpl-aaaaaaaaa"), "/", { headers: documentHeaders }),
      makeDeps({ fetch: fetchMock as unknown as typeof fetch }),
    );
    if (result.kind !== "response") throw new Error("expected response");
    expect(result.response.status).toBe(410);
    expect(await result.response.text()).toContain("reported by Vercel just now");
  });

  it("explains a rejected bypass secret instead of sending the visitor to sign in", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(null, {
          status: 302,
          headers: { location: "https://vercel.com/sso-api?url=x", "set-cookie": "_vercel_sso_nonce=n" },
        }),
    );
    const result = await route(
      req(C_HOST, "/", { headers: documentHeaders }),
      makeDeps({ fetch: fetchMock as unknown as typeof fetch }),
    );
    if (result.kind !== "response") throw new Error("expected response");
    expect(result.response.status).toBe(502);
    expect(await result.response.text()).toContain("bypass secret");
  });
});

describe("route: tombstones and missing history", () => {
  const withDeleted = mergeSnapshot(fullLedger, { deployments: [A, C], complete: true, now: NOW });

  it("returns 410 with the record of what was live, and never fetches", async () => {
    const deps = makeDeps({ ledger: withDeleted });
    // 1.5 days ago B was live, and B has been deleted.
    const result = await route(req(at("36h-ago"), "/pricing", { headers: { accept: "text/html" } }), deps);
    if (result.kind !== "response") throw new Error("expected response");
    expect(result.response.status).toBe(410);
    const html = await result.response.text();
    expect(html).toContain("This deployment no longer exists");
    expect(html).toContain(B.url);
    expect(html).toContain("Commit B");
    // Links to the nearest surviving stretches on either side, keeping the path.
    expect(html).toContain(`https://${A_HOST}/pricing`);
    expect(html).toContain(`https://${C_HOST}/pricing`);
    expect(html).not.toContain("https://dpl-");
    expect(deps.fetch).not.toHaveBeenCalled();
  });

  it("returns 410 for sub-resources of a deleted deployment too", async () => {
    const result = await route(req(at("36h-ago"), "/app.js"), makeDeps({ ledger: withDeleted }));
    expect(result.kind === "response" && result.response.status).toBe(410);
  });

  it("returns 404 for a time before recorded history, linking to the oldest deployment", async () => {
    const result = await route(req(at("30d-ago"), "/about"), makeDeps());
    if (result.kind !== "response") throw new Error("expected response");
    expect(result.response.status).toBe(404);
    expect(await result.response.text()).toContain(`https://${A_HOST}/about`);
  });

  it("returns 404 when the ledger is empty", async () => {
    const result = await route(req(at("latest")), makeDeps({ ledger: emptyLedger("prj_1") }));
    expect(result.kind === "response" && result.response.status).toBe(404);
  });
});

describe("route: relative labels", () => {
  it("moves a page load on a relative label to the fixed address of what it resolved to", async () => {
    for (const [label, host] of [
      ["latest", C_HOST],
      ["60h-ago", A_HOST],
      ["36h-ago", B_HOST],
      // Today is not over yet, so today's date is relative too.
      ["2026-12-08", C_HOST],
    ]) {
      const deps = makeDeps();
      const result = await route(req(at(label), "/pricing?x=1", { headers: asPage }), deps);
      if (result.kind !== "response") throw new Error(`${label}: expected response`);
      expect(result.response.status, label).toBe(302);
      expect(result.response.headers.get("location"), label).toBe(`https://${host}/pricing?x=1`);
      expect(result.response.headers.get("cache-control"), label).toContain("no-store");
      // The old deployment is not contacted until the address is fixed.
      expect(deps.fetch).not.toHaveBeenCalled();
    }
  });

  it("serves the page in place once the address is fixed", async () => {
    const fetchMock = vi.fn(async () => new Response("<body></body>", { headers: { "content-type": "text/html" } }));
    for (const host of [C_HOST, at("2026-12-07"), at("dpl-ccccccccc"), at("sha-cccccccc")]) {
      const result = await route(
        req(host, "/", { headers: asPage }),
        makeDeps({ fetch: fetchMock as unknown as typeof fetch }),
      );
      expect(result.kind === "response" && result.response.status, host).toBe(200);
    }
  });

  it("gives a page and its later requests the same deployment even after production changes", async () => {
    // The page loads on `latest` while C is live and is moved to C's address.
    const first = await route(req(at("latest"), "/", { headers: asPage }), makeDeps());
    if (first.kind !== "response") throw new Error("expected response");
    const fixed = new URL(first.response.headers.get("location")!).host;

    // Then D is promoted. A chunk the page asks for a minute later must still come from C.
    const D = dep("D", NOW + 30_000);
    const later = mergeSnapshot(fullLedger, { deployments: [A, B, C, D], complete: true, now: NOW + 30_000 });
    const deps = makeDeps({ ledger: later, now: () => NOW + 60_000 });
    const chunk = await route(req(fixed, "/chunk.js", { headers: asScript }), deps);
    expect(chunk.kind === "rewrite" && chunk.url).toBe(`https://${C.url}/chunk.js`);
    // On the relative label itself, the same request would now reach D.
    const drifted = await route(req(at("latest"), "/chunk.js", { headers: asScript }), deps);
    expect(drifted.kind === "rewrite" && drifted.url).toBe(`https://${D.url}/chunk.js`);
  });

  it("still answers scripts and API clients on a relative label without redirecting", async () => {
    const result = await route(req(at("latest"), "/app.js", { headers: asScript }), makeDeps());
    expect(result.kind === "rewrite" && result.url).toBe(`https://${C.url}/app.js`);
  });

  it("does not redirect to the address it is already on", async () => {
    // C went live this very second, so its fixed address is still in the future
    // and counts as relative. Redirecting to it would loop.
    const justNow = mergeSnapshot(emptyLedger("prj_1"), {
      deployments: [A, dep("C", NOW + 400)],
      complete: true,
      now: NOW + 500,
    });
    const fetchMock = vi.fn(async () => new Response("<body></body>", { headers: { "content-type": "text/html" } }));
    const result = await route(
      req(at("2026-12-08t120001"), "/", { headers: asPage }),
      makeDeps({ ledger: justNow, now: () => NOW + 500, fetch: fetchMock as unknown as typeof fetch }),
    );
    expect(result.kind === "response" && result.response.status).toBe(200);
  });
});

describe("route: a deployment that was rolled back to", () => {
  // A, then B, then a rollback to A. A has two separate stretches.
  const HOUR = 3_600_000;
  const rolledBack: Ledger = {
    ...mergeSnapshot(emptyLedger("prj_1"), { deployments: [A, B], complete: true, now: NOW }),
    events: [
      { at: NOW - 3 * DAY, id: "dpl_A", source: "alias" },
      { at: NOW - 2 * DAY, id: "dpl_B", source: "alias" },
      // Rollbacks arrive with millisecond times.
      { at: NOW - 6 * HOUR + 250, id: "dpl_A", source: "webhook" },
    ],
  };

  async function context(host: string) {
    const result = await route(req(host, "/_wayback/context"), makeDeps({ ledger: rolledBack }));
    if (result.kind !== "response") throw new Error("expected response");
    return (await result.response.json()) as {
      current: { key: string; from: number; source: string };
      prev: { label: string } | null;
      next: { label: string } | null;
    };
  }

  it("steps older through all three stretches and stops", async () => {
    const seen: [string, number][] = [];
    let host: string | null = at("latest");
    // A link by deployment key sends "older" from B back to A's newest stretch,
    // which loops between the two forever and never reaches the first one.
    for (let i = 0; host !== null && i < 10; i++) {
      const ctx = await context(host);
      seen.push([ctx.current.key, ctx.current.from]);
      host = ctx.prev ? at(ctx.prev.label) : null;
    }
    expect(seen).toEqual([
      ["aaaaaaaaa", NOW - 6 * HOUR + 250],
      ["bbbbbbbbb", NOW - 2 * DAY],
      ["aaaaaaaaa", NOW - 3 * DAY],
    ]);
  });

  it("steps newer through all three stretches and stops", async () => {
    const seen: [string, number][] = [];
    let host: string | null = A_HOST;
    for (let i = 0; host !== null && i < 10; i++) {
      const ctx = await context(host);
      seen.push([ctx.current.key, ctx.current.from]);
      host = ctx.next ? at(ctx.next.label) : null;
    }
    expect(seen.map(([key]) => key)).toEqual(["aaaaaaaaa", "bbbbbbbbb", "aaaaaaaaa"]);
    expect(seen[2][1]).toBe(NOW - 6 * HOUR + 250);
  });

  it("says how each start time is known", async () => {
    expect((await context(at("latest"))).current.source).toBe("webhook");
    expect((await context(B_HOST)).current.source).toBe("alias");
  });
});

describe("route: data requests", () => {
  const apiResponse = () =>
    new Response('{"items":[]}', {
      headers: {
        "content-type": "application/json",
        "set-cookie": "session=anon; Domain=phil.bingo; Path=/",
        etag: '"v1"',
      },
    });

  it("fetches a fetch() call itself and drops any cookie the old code sets", async () => {
    const fetchMock = vi.fn(async () => apiResponse());
    const result = await route(
      req(B_HOST, "/api/items?page=2", {
        headers: {
          ...asFetch,
          cookie: "session=abc",
          authorization: "Bearer user-token",
          "x-vercel-oidc-token": "oidc",
          "accept-encoding": "gzip, br",
          "if-none-match": '"v0"',
          rsc: "1",
        },
      }),
      makeDeps({ fetch: fetchMock as unknown as typeof fetch }),
    );
    if (result.kind !== "response") throw new Error(`expected response, got ${result.kind}`);

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`https://${B.url}/api/items?page=2`);
    expect(init.method).toBe("GET");
    expect(init.redirect).toBe("manual");
    const sent = new Headers(init.headers);
    expect(sent.get("x-vercel-protection-bypass")).toBe("SECRET");
    expect(sent.get("cookie")).toBeNull();
    expect(sent.get("authorization")).toBeNull();
    expect(sent.get("x-vercel-oidc-token")).toBeNull();
    // What the app's own code sent is kept, so framework requests still work.
    expect(sent.get("rsc")).toBe("1");
    expect(sent.get("if-none-match")).toBe('"v0"');
    expect(sent.get("accept-encoding")).toBe("identity");

    expect(result.response.status).toBe(200);
    expect(result.response.headers.get("set-cookie")).toBeNull();
    expect(result.response.headers.get("etag")).toBe('"v1"');
    expect(result.response.headers.get("x-wayback-deployment")).toBe("dpl_B");
    expect(result.response.headers.get("cache-control")).toBe("private, no-store");
    expect(await result.response.text()).toBe('{"items":[]}');
  });

  it("never adds the toolbar to a data response, even an HTML one", async () => {
    const html = "<html><body><p>fragment</p></body></html>";
    const fetchMock = vi.fn(async () => new Response(html, { headers: { "content-type": "text/html" } }));
    const result = await route(
      req(B_HOST, "/partial", { headers: asFetch }),
      makeDeps({ fetch: fetchMock as unknown as typeof fetch }),
    );
    expect(result.kind === "response" && (await result.response.text())).toBe(html);
  });

  it("treats a frame and a client with no fetch metadata the same way", async () => {
    const clients: Record<string, string>[] = [
      { "sec-fetch-dest": "iframe", accept: "text/html" },
      { accept: "application/json" },
      {},
    ];
    for (const headers of clients) {
      const fetchMock = vi.fn(async () => apiResponse());
      const result = await route(
        req(B_HOST, "/api/items", { headers }),
        makeDeps({ fetch: fetchMock as unknown as typeof fetch }),
      );
      expect(result.kind === "response" && result.response.headers.get("set-cookie")).toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
  });

  it("forwards HEAD as HEAD", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { headers: { "set-cookie": "a=b" } }));
    const result = await route(
      req(B_HOST, "/api/items", { method: "HEAD", headers: asFetch }),
      makeDeps({ fetch: fetchMock as unknown as typeof fetch }),
    );
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.method).toBe("HEAD");
    expect(result.kind === "response" && result.response.headers.get("set-cookie")).toBeNull();
  });

  it("keeps redirects from an API on the same address", async () => {
    const fetchMock = vi.fn(
      async () => new Response(null, { status: 307, headers: { location: "https://gonzo.phil.bingo/api/v2/items" } }),
    );
    const result = await route(
      req(B_HOST, "/api/items", { headers: asFetch }),
      makeDeps({ fetch: fetchMock as unknown as typeof fetch }),
    );
    expect(result.kind === "response" && result.response.headers.get("location")).toBe(
      `https://${B_HOST}/api/v2/items`,
    );
  });

  it("leaves range requests, event streams and preflights to a plain rewrite", async () => {
    const cases: { method?: string; headers: Record<string, string> }[] = [
      { headers: { ...asFetch, range: "bytes=0-99" } },
      { headers: { "sec-fetch-dest": "empty", accept: "text/event-stream" } },
      { method: "OPTIONS", headers: asFetch },
      { headers: { "sec-fetch-dest": "image" } },
      { headers: { "sec-fetch-dest": "font" } },
    ];
    for (const init of cases) {
      const deps = makeDeps();
      const result = await route(req(B_HOST, "/thing", init), deps);
      expect(result.kind, JSON.stringify(init)).toBe("rewrite");
      expect(deps.fetch).not.toHaveBeenCalled();
    }
  });

  it("shows the record when the deployment turns out to be gone", async () => {
    const fetchMock = vi.fn(
      async () => new Response("gone", { status: 404, headers: { "x-vercel-error": "DEPLOYMENT_NOT_FOUND" } }),
    );
    const result = await route(
      req(B_HOST, "/api/items", { headers: asFetch }),
      makeDeps({ fetch: fetchMock as unknown as typeof fetch }),
    );
    expect(result.kind === "response" && result.response.status).toBe(410);
  });

  it("rewrites, with cookies in both directions, when the project opts in to writes", async () => {
    const registry: Registry = { version: 1, projects: [{ ...project, allowWrites: true }] };
    const deps = makeDeps({ registry });
    const result = await route(
      req(B_HOST, "/api/items", { headers: { ...asFetch, cookie: "session=abc" } }),
      deps,
    );
    if (result.kind !== "rewrite") throw new Error("expected rewrite");
    expect(result.requestHeaders.get("cookie")).toBe("session=abc");
    expect(deps.fetch).not.toHaveBeenCalled();
  });
});

describe("route: the shared domain", () => {
  const SHARED = "wayback.example";
  const hostDomain = { domain: SHARED, zone: SHARED };
  // gonzo has both forms of address. solo has only the shared one, and no domain of its own.
  const solo: TrackedProject = { id: "prj_2", name: "solo", host: "solo.vercel.app", slug: "solo", bypassSecret: "SOLO", addedAt: 0 };
  const registry: Registry = { version: 1, hostDomain, projects: [{ ...project, slug: "gonzo" }, solo] };
  const on = (label: string, slug = "gonzo") => `${label}--${slug}.${SHARED}`;

  it("routes <when>--<project> to the same deployment as the project's own domain", async () => {
    for (const host of [on("2026-12-06t1200"), B_HOST]) {
      const result = await route(req(host, "/app.js", { headers: asScript }), makeDeps({ registry }));
      expect(result.kind === "rewrite" && result.url, host).toBe(`https://${B.url}/app.js`);
    }
  });

  it("finds a project by its label, so it needs no domain of its own", async () => {
    const result = await route(req(on("latest", "solo"), "/app.js", { headers: asScript }), makeDeps({ registry }));
    if (result.kind !== "rewrite") throw new Error(`expected rewrite, got ${result.kind}`);
    expect(result.url).toBe(`https://${C.url}/app.js`);
    expect(result.requestHeaders.get("x-vercel-protection-bypass")).toBe("SOLO");
  });

  it("returns 404 for a label that no project has", async () => {
    const result = await route(req(on("latest", "nope")), makeDeps({ registry }));
    if (result.kind !== "response") throw new Error("expected response");
    expect(result.response.status).toBe(404);
    expect(await result.response.text()).toContain("nope is not tracked");
  });

  it("keeps the redirect from a relative label on the shared domain", async () => {
    const result = await route(req(on("latest"), "/pricing?x=1", { headers: asPage }), makeDeps({ registry }));
    if (result.kind !== "response") throw new Error("expected response");
    expect(result.response.status).toBe(302);
    expect(result.response.headers.get("location")).toBe(`https://${on("2026-12-07t1200")}/pricing?x=1`);
  });

  it("keeps the bar's links, tombstone links and redirects on the shared domain", async () => {
    const context = await route(req(on("2026-12-06t1200"), "/_wayback/context"), makeDeps({ registry }));
    if (context.kind !== "response") throw new Error("expected response");
    const ctx = await context.response.json();
    expect(ctx.tail).toBe(`--gonzo.${SHARED}`);
    expect(`${ctx.prev.label}${ctx.tail}`).toBe(on("2026-12-05t1200"));
    expect(`${ctx.next.label}${ctx.tail}`).toBe(on("2026-12-07t1200"));

    const withDeleted = mergeSnapshot(fullLedger, { deployments: [A, C], complete: true, now: NOW });
    const tombstone = await route(
      req(on("2026-12-06t1200"), "/pricing", { headers: asPage }),
      makeDeps({ registry, ledger: withDeleted }),
    );
    if (tombstone.kind !== "response") throw new Error("expected response");
    const html = await tombstone.response.text();
    expect(html).toContain(`https://${on("2026-12-05t1200")}/pricing`);
    expect(html).toContain(`https://${on("2026-12-07t1200")}/pricing`);
    expect(html).not.toContain(".wayback.gonzo.phil.bingo");

    const fetchMock = vi.fn(
      async () => new Response(null, { status: 308, headers: { location: "https://gonzo.phil.bingo/login" } }),
    );
    const redirect = await route(
      req(on("2026-12-06t1200"), "/", { headers: asPage }),
      makeDeps({ registry, fetch: fetchMock as unknown as typeof fetch }),
    );
    expect(redirect.kind === "response" && redirect.response.headers.get("location")).toBe(
      `https://${on("2026-12-06t1200")}/login`,
    );
  });

  it("lets the UI's own hosts through", async () => {
    const getRegistry = vi.fn(async () => registry);
    expect(await route(req(SHARED), makeDeps({ getRegistry }))).toEqual({ kind: "pass" });
    // The common case reads nothing at all.
    expect(getRegistry).not.toHaveBeenCalled();
    // This shared domain is named `wayback.<something>`, which must not make
    // its other hosts look like addresses under a project's own domain.
    expect(await route(req(`www.${SHARED}`), makeDeps({ registry }))).toEqual({ kind: "pass" });
  });

  it("does not route the shared form until a shared domain is set up", async () => {
    const deps = makeDeps({ registry: { version: 1, projects: [{ ...project, slug: "gonzo" }] } });
    const result = await route(req(on("latest"), "/app.js", { headers: asScript }), deps);
    expect(result.kind).toBe("response");
    expect(deps.fetch).not.toHaveBeenCalled();
  });
});

describe("route: toolbar endpoints", () => {
  it("serves the toolbar script from the dated host", async () => {
    const result = await route(req(at("latest"), "/_wayback/toolbar.js"), makeDeps());
    if (result.kind !== "response") throw new Error("expected response");
    expect(result.response.headers.get("content-type")).toContain("javascript");
    expect(await result.response.text()).toContain("wayback-toolbar");
  });

  it("describes the current deployment and its surviving neighbours", async () => {
    const withDeleted = mergeSnapshot(fullLedger, { deployments: [A, C], complete: true, now: NOW });
    const result = await route(req(at("latest"), "/_wayback/context"), makeDeps({ ledger: withDeleted }));
    if (result.kind !== "response") throw new Error("expected response");
    const ctx = await result.response.json();
    expect(ctx.current.key).toBe("ccccccccc");
    expect(ctx.current.commitUrl).toBe(`https://github.com/pbzona/gonzo-agent/commit/${C.sha}`);
    // B is deleted, so "older" skips it and lands on A.
    expect(ctx.prev.key).toBe("aaaaaaaaa");
    expect(at(ctx.prev.label)).toBe(A_HOST);
    expect(ctx.next).toBeNull();
    expect(ctx.timeline).toBe("https://wayback.example/p/gonzo");
  });
});

describe("injectBeforeBodyEnd", () => {
  async function run(chunks: string[], tag = "<TAG>") {
    const encoder = new TextEncoder();
    const source = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const c of chunks) controller.enqueue(encoder.encode(c));
        controller.close();
      },
    });
    return new Response(source.pipeThrough(injectBeforeBodyEnd(tag))).text();
  }

  it("inserts before the closing body tag", async () => {
    expect(await run(["<body>hi</body></html>"])).toBe("<body>hi<TAG></body></html>");
  });

  it("handles a closing tag split across chunks", async () => {
    expect(await run(["<body>hi</bo", "dy></html>"])).toBe("<body>hi<TAG></body></html>");
    expect(await run(["<body>hi<", "/body>", "</html>"])).toBe("<body>hi<TAG></body></html>");
  });

  it("is case-insensitive and appends when there is no body end", async () => {
    expect(await run(["<BODY>x</BODY>"])).toBe("<BODY>x<TAG></BODY>");
    expect(await run(["<p>fragment</p>"])).toBe("<p>fragment</p><TAG>");
  });

  it("passes later chunks through after injecting, and keeps multi-byte characters intact", async () => {
    expect(await run(["<body>é</body>", "<!-- tail ✓ -->"])).toBe("<body>é<TAG></body><!-- tail ✓ -->");
    const bytes = new TextEncoder().encode("<body>日本語</body>");
    const source = new ReadableStream<Uint8Array>({
      start(controller) {
        // Split in the middle of a three-byte character.
        controller.enqueue(bytes.slice(0, 8));
        controller.enqueue(bytes.slice(8));
        controller.close();
      },
    });
    expect(await new Response(source.pipeThrough(injectBeforeBodyEnd("<TAG>"))).text()).toBe(
      "<body>日本語<TAG></body>",
    );
  });
});
