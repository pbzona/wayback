/** Environment configuration. Read lazily so the build does not need the values. */

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
}

export const env = {
  /** Vercel API token with access to the team. Optional: see `hasToken`. */
  token: () => required("WAYBACK_VERCEL_TOKEN"),
  /**
   * Routing needs only Blob. The token is needed to add projects from the web
   * UI and for the scheduled reconcile; without it, use `pnpm wayback` locally.
   */
  hasToken: () => Boolean(process.env.WAYBACK_VERCEL_TOKEN),
  /** The team that owns Wayback and the tracked projects. */
  teamId: () => required("WAYBACK_TEAM_ID"),
  /** The Wayback project itself, which the wildcard domains are attached to. */
  projectId: () => process.env.WAYBACK_PROJECT_ID ?? required("VERCEL_PROJECT_ID"),
  /** Public origin of the Wayback UI, used in links from tombstones and the toolbar. */
  uiOrigin: () => {
    if (process.env.WAYBACK_UI_ORIGIN) return process.env.WAYBACK_UI_ORIGIN.replace(/\/$/, "");
    const prod = process.env.VERCEL_PROJECT_PRODUCTION_URL;
    return prod ? `https://${prod}` : "";
  },
  /** Shared secret Vercel sends with cron invocations. */
  cronSecret: () => process.env.CRON_SECRET,
};
