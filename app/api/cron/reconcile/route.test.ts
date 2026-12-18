import { afterEach, expect, it, vi } from "vitest";
import { GET } from "./route";

vi.mock("@/lib/config", () => ({ env: { cronSecret: () => process.env.CRON_SECRET } }));
vi.mock("@/lib/vercel", () => ({ hasApiAccess: () => false }));
vi.mock("@/lib/sync", () => ({ refreshAll: vi.fn() }));

afterEach(() => vi.unstubAllEnvs());

it.each([
  [undefined, "Bearer undefined", 401],
  ["", "", 401],
  ["secret", "", 401],
  ["secret", "Bearer wrong", 401],
  ["secret", "Bearer secret", 200],
] as const)("checks cron credentials before checking API access (%#)", async (secret, authorization, status) => {
  vi.stubEnv("CRON_SECRET", secret);
  const request = new Request("https://example.org/api/cron/reconcile", { headers: { authorization } });
  expect((await GET(request)).status).toBe(status);
});
