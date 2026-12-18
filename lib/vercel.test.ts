import { afterEach, expect, it, vi } from "vitest";
import { listProductionDeployments, setTransport } from "./vercel";

afterEach(() => vi.unstubAllEnvs());

it("follows the production history past 2,000 deployments", async () => {
  vi.stubEnv("WAYBACK_TEAM_ID", "team");
  let page = 0;
  setTransport(async ({ path }) => {
    const params = new URL(path, "https://api.vercel.com").searchParams;
    expect(params.get("until")).toBe(page ? String(100 - page) : null);
    page++;
    const deployments = Array.from({ length: 100 }, (_, i) => ({ uid: `${page}-${i}` }));
    return { status: 200, json: { deployments, pagination: { next: page === 21 ? null : 100 - page } } };
  });
  const result = await listProductionDeployments("prj");
  expect(result.complete).toBe(true);
  expect(result.deployments).toHaveLength(2100);
});

it("rejects a stalled cursor rather than reporting a partial list as complete", async () => {
  vi.stubEnv("WAYBACK_TEAM_ID", "team");
  setTransport(async () => ({ status: 200, json: { deployments: [], pagination: { next: 42 } } }));
  await expect(listProductionDeployments("prj")).rejects.toThrow("cursor");
});
