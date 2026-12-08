# Wayback

Open any past production deployment of a Vercel project by putting a date in front of its domain.

```
https://2026-12-01t1432.wayback.gonzo.phil.bingo/checkout
```

That address shows what `gonzo.phil.bingo` was serving at 14:32 UTC on 1 December 2026. Wayback is a separate Vercel project that looks up which deployment was live at that moment and rewrites the request to it.

Wayback is a router, not an archive. It keeps a small record of which deployment was live when, and no page content. If the retention policy has deleted a deployment, its address returns a tombstone that says what was live and links to the nearest deployments that still exist.

## Addresses

The first label of the hostname says when. Times are UTC.

| Label | Meaning |
| --- | --- |
| `2026-12-01` | The end of that day |
| `2026-12-01t1432` | That minute. Add seconds as `t143205` |
| `7d-ago` | Relative to now. Units are `m`, `h`, `d` and `w` |
| `dpl-kyppdhqrj` | One exact deployment, by the random part of its URL |
| `sha-ad108fe` | The most recent deployment built from that commit |
| `latest` | Whatever is live now |

Every address is permanent, so it can be pasted into a ticket.

On an HTML page, Wayback adds a small bar that shows the deployment's commit and how long it was live, with links to the previous and next deployment on the same path. The `[` and `]` keys do the same.

## How it works

| Piece | Vercel primitive | Role |
| --- | --- | --- |
| Router | Routing Middleware (`proxy.ts`) on `*.wayback.<project domain>` | Resolves the hostname and rewrites to the deployment |
| Ledger | One JSON file per project in a private Blob store | Which deployment was live in which interval, with commit and author |
| Ledger feed | Account webhook, REST API | Promotions, rollbacks and deletions; the deployments list for backfill |
| Reconcile | Cron, every 15 minutes | Repairs missed webhooks and notices deleted deployments |
| UI | Next.js app on the project's own domain | Project list, timeline, "go to a moment" |

For each request to a Wayback hostname, the router:

1. Finds the tracked project from the hostname and resolves the label against its ledger.
2. Returns a tombstone (410) if that deployment is gone, or a 404 if the time is before recorded history.
3. Refuses anything other than `GET`, `HEAD` and `OPTIONS` with a 405.
4. Removes cookies, `Authorization` and platform headers, then sets the tracked project's `x-vercel-protection-bypass` secret. The bypass has to be sent explicitly on every request.
5. Rewrites to the deployment URL. Full-page navigations are fetched by the router instead, so it can add the bar, drop `Set-Cookie` and keep redirects to the project's own host inside the same point in time.

## Set up

You need the Vercel CLI, logged in to the team that owns the projects you want to track.

```bash
pnpm install
vercel link                                                   # create or link the Wayback project
vercel blob create-store wayback-ledger --access private --yes
pnpm wayback init --domain wayback.example.com                # team-only access, env vars, UI domain
vercel deploy --prod
pnpm wayback add my-project another-project                   # track projects
pnpm wayback webhook --origin https://wayback.example.com     # promotions and rollbacks
```

`pnpm wayback add` does four things for each project, and can be run again safely:

1. Creates a Protection Bypass for Automation secret on the project, for Wayback alone.
2. Attaches `*.wayback.<the project's production domain>` to the Wayback project.
3. Creates the wildcard DNS record if the domain is on Vercel DNS and needs one. If the domain is hosted elsewhere, it prints the records to add by hand.
4. Reads the project's production deployments into the ledger.

`pnpm wayback remove <project>` undoes all four.

### The API token is optional

The CLI talks to the Vercel API through your `vercel` login, so it needs no token. Routing needs only the Blob store, and the webhook updates the ledger from its own payload.

Set `WAYBACK_VERCEL_TOKEN` on the project if you also want to add and refresh projects from the web UI, and to have the scheduled reconcile notice deployments that were deleted without a webhook.

### Environment

| Variable | Set by | Purpose |
| --- | --- | --- |
| `BLOB_READ_WRITE_TOKEN` | `vercel blob create-store` | The private store holding the registry and ledgers |
| `WAYBACK_TEAM_ID`, `WAYBACK_PROJECT_ID` | `pnpm wayback init` | The team, and the Wayback project the wildcards attach to |
| `WAYBACK_UI_ORIGIN` | `pnpm wayback init --domain` | Origin of the UI, for links from tombstones and the bar |
| `CRON_SECRET` | `pnpm wayback init` | Authenticates the scheduled reconcile |
| `WAYBACK_VERCEL_TOKEN` | You, optionally | Lets the deployed app call the Vercel API |
| `WAYBACK_ADMIN` | You, optionally | Set to `off` to disable every change from the web UI and API |

## Access and safety

- **Team-only by default.** `pnpm wayback init` requires Vercel Authentication on every deployment and domain of the Wayback project. Old deployments can contain things that were removed on purpose, so think before opening it up. If you do, set `WAYBACK_ADMIN=off`.
- **Read-only.** Writes are refused, so old code cannot change today's data. A project can opt in to writes and cookies with `allowWrites` in the registry.
- **Retention is respected.** Wayback rewrites to deployments and never aliases them, so it does not keep a deployment alive past its retention policy.
- **Secrets stay server-side.** Bypass secrets live in the private Blob store and are never sent to the browser.

## Limits

- **Old code runs against today's backends.** A deployment keeps the environment variables it was built with and talks to current data. Static and prerendered pages are reliable; dynamic pages are best-effort, and ISR pages can regenerate with current data.
- **Same-site with production.** Wayback hostnames are subdomains of the project's own domain. Scripts on an old page can read and set cookies scoped to the parent domain, even though the router strips cookies from requests. Use a separate domain if that matters.
- **Hostname-dependent apps.** The deployment sees its own `*.vercel.app` host, not the production host. Apps that choose a tenant from the hostname need their own handling.
- **History before install is approximate.** Backfill uses each deployment's alias time and cannot see earlier rollbacks. After install, the webhook records them exactly.
- **Rolling releases are not modelled.** During a rolling release, the ledger shows only the deployment that was promoted.
- **A project needs a custom production domain.** Wayback hostnames live under it.
- **Do not open a new wildcard in the first seconds.** A lookup made before the wildcard is live is cached as "no such name" for up to 10 minutes.

## Development

```bash
pnpm test        # unit tests for parsing, the ledger and the router
pnpm typecheck
pnpm dev
```

The routing logic is in `lib/router.ts` and has no Next.js imports, so it is tested with plain `Request` objects. `lib/ledger.ts` and `lib/when.ts` are pure.
