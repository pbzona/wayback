# Wayback

Open any past production deployment of a Vercel project by putting a date in front of its name.

```
https://2026-12-01t1432--gonzo.wayback.example.com/checkout
```

That address shows what the `gonzo` project was serving in production at 14:32 UTC on 1 December 2026. Wayback is a separate Vercel project that looks up which deployment was live at that moment and rewrites the request to it.

Wayback is a router, not an archive. It keeps a small record of which deployment was live when, and no page content. If the retention policy has deleted a deployment, its address returns a tombstone that says what was live and links to the nearest deployments that still exist.

## Addresses

A hostname is `<when>--<project>.<your Wayback domain>`. One wildcard on that domain covers every project, so tracking a project needs no domain, certificate or DNS change.

The part before `--` says when. Times are UTC.

| Label | Meaning |
| --- | --- |
| `2026-12-01` | The end of that day |
| `2026-12-01t1432` | That minute. Add seconds as `t143205`, or milliseconds as `t143205123` |
| `dpl-kyppdhqrj` | One exact deployment, by the random part of its URL |
| `sha-ad108fe` | The most recent deployment built from that commit |
| `7d-ago` | Relative to now. Units are `m`, `h`, `d` and `w` |
| `latest` | Whatever is live now |

A date or time in the past is permanent, so it can be pasted into a ticket.

`7d-ago`, `latest` and today's date are relative: they mean something different each time they are read. Opening a page on one redirects to the permanent address of what it resolved to, so the page and everything it loads afterwards come from one deployment. Scripts and API clients are answered in place.

On an HTML page, Wayback adds a small bar that shows the deployment's commit and how long it was live, with links to the previous and next production change on the same path. The `[` and `]` keys do the same. These links go by time, not by deployment, so a deployment that was rolled back to appears once for each stretch it was live.

For pages with a Content Security Policy header, Wayback authorizes its toolbar script and styles with a per-response nonce and allows the toolbar’s same-origin context request. A separate policy in a `<meta>` tag or a sandbox can still block the toolbar.

## How it works

| Piece | Vercel primitive | Role |
| --- | --- | --- |
| Router | Routing Middleware (`proxy.ts`) on `*.<Wayback domain>` | Resolves the hostname and rewrites to the deployment |
| Ledger | One JSON file per project in a private Blob store | Which deployment was live in which interval, with commit and author |
| Ledger feed | Account webhook, REST API | Promotions, rollbacks and deletions; the deployments list for backfill |
| Reconcile | Cron, every 15 minutes | Repairs missed webhooks and notices deleted deployments |
| UI | Next.js app on the Wayback project's own domain | Project list, timeline, "go to a moment" |

For each request to a Wayback hostname, the router:

1. Finds the tracked project from the hostname and resolves the label against its ledger.
2. Returns a tombstone (410) if that deployment is gone, or a 404 if the time is before recorded history.
3. Refuses anything other than `GET`, `HEAD` and `OPTIONS` with a 405.
4. Removes cookies, `Authorization` and platform headers, then sets the tracked project's `x-vercel-protection-bypass` secret. The bypass has to be sent explicitly on every request.
5. Sends the request to the deployment in one of two ways:
   - **Pages and data requests** (page loads, `fetch` and XHR calls, frames) are fetched by the router. It drops any `Set-Cookie` from the response and keeps redirects to the project's own host inside the same point in time. Pages also get the bar.
   - **Static sub-resources** (scripts, styles, images, fonts, media) are rewritten to the deployment URL and passed through untouched. So are range requests and event streams.

The ledger and the registry are each written with a condition on the version that was read (Blob's `ifMatch`), and the update is applied again if another writer saved first. A webhook and the scheduled reconcile can therefore run at the same moment without one overwriting the other.

## Set up

You need the Vercel CLI, logged in to the team that owns the projects you want to track.

```bash
pnpm install
vercel link                                                   # create or link the Wayback project
vercel blob create-store wayback-ledger --access private --yes
pnpm wayback init --domain wayback.example.com                # team-only access, env vars, UI domain
vercel deploy --prod
pnpm wayback domain wayback.example.com                       # the one wildcard for every project
pnpm wayback add my-project another-project                   # track projects
pnpm wayback webhook --origin https://wayback.example.com     # promotions and rollbacks
```

`pnpm wayback domain` attaches `*.wayback.example.com` to the Wayback project. This is the only domain and DNS work there is. On Vercel nameservers it is automatic; for a domain hosted elsewhere it prints the three records to add, once. The UI and the dated hostnames can share a domain, as above.

The domain is stored in the registry, not in an environment variable, so setting it needs no redeploy. It cannot be changed afterwards: every address in use would break, and the command refuses.

`pnpm wayback add` then does two things for each project, and can be run again safely:

1. Creates a Protection Bypass for Automation secret on the project, for Wayback alone.
2. Reads the project's production deployments into the ledger.

`pnpm wayback remove <project>` revokes that secret and deletes the project's ledger.

### Commands

| Command | What it does |
| --- | --- |
| `pnpm wayback init --domain <ui domain>` | One-time setup: team-only access, environment variables, the UI's domain |
| `pnpm wayback domain <domain>` | Sets the shared domain and gives every tracked project its address on it |
| `pnpm wayback add <project> ... [--own-domain]` | Tracks projects, or repairs the setup of ones already tracked |
| `pnpm wayback writes <project> on\|off` | Enables or disables forwarding writes and credentials for one tracked project |
| `pnpm wayback refresh [<project> ...]` | Re-reads production history from the Vercel API |
| `pnpm wayback remove <project>` | Stops tracking a project and undoes what `add` created |
| `pnpm wayback webhook --origin <ui origin>` | Registers the team webhook for promotions, rollbacks and deletions |
| `pnpm wayback list` | Shows tracked projects, their addresses and the shared domain |

`init`, `domain`, `add`, `refresh` and `webhook` can be run again safely.

### Hostnames under a project's own domain

`pnpm wayback add my-project --own-domain` also serves the project at `<when>.wayback.<its production domain>`, such as `2026-12-01t1432.wayback.gonzo.example.com`. Both forms then work. This is the only form there is if you never run `pnpm wayback domain`.

It reads more naturally, and it costs three things: the project needs a custom production domain, each project needs its own wildcard and DNS record, and old pages are on the same site as production (see Limits). The option is offered by the CLI and by the API (`"ownDomain": true`), not by the form in the web UI. Once a project has it, it keeps it.

For each such project, `add` also does this:

1. Attaches `*.wayback.<the project's production domain>` to the Wayback project.
2. Creates the wildcard DNS record if the domain is on Vercel DNS and needs one. If the domain is hosted elsewhere, it prints the records to add by hand.

`remove` deletes that wildcard and record again.

Do not open a new address of this form in the first seconds after adding it. A lookup made before the wildcard is live is cached as "no such name" for up to 10 minutes.

### The API token is optional

The CLI talks to the Vercel API through your `vercel` login, so it needs no token. Routing needs only the Blob store, and the webhook updates the ledger from its own payload.

Set `WAYBACK_VERCEL_TOKEN` on the project if you also want to add and refresh projects from the web UI, and to have the scheduled reconcile notice deployments that were deleted without a webhook.

### Environment

| Variable | Set by | Purpose |
| --- | --- | --- |
| `BLOB_READ_WRITE_TOKEN` | `vercel blob create-store` | The private store holding the registry and ledgers |
| `WAYBACK_TEAM_ID`, `WAYBACK_PROJECT_ID` | `pnpm wayback init` | The team, and the Wayback project the wildcards attach to |
| `WAYBACK_UI_ORIGIN` | `pnpm wayback init --domain` | Origin of the UI, for links from tombstones and the bar |
| `CRON_SECRET` | `pnpm wayback init` | Required for scheduled reconciliation. Missing or incorrect credentials return 401 |
| `WAYBACK_VERCEL_TOKEN` | You, optionally | Lets the deployed app call the Vercel API |
| `WAYBACK_ADMIN` | You, optionally | Set to `off` to disable every change from the web UI and API |

## Access and safety

- **Team-only by default.** `pnpm wayback init` requires Vercel Authentication on every deployment and domain of the Wayback project. Old deployments can contain things that were removed on purpose, so think before opening it up. If you do, set `WAYBACK_ADMIN=off`. Each dated hostname is a separate host, so the browser passes through Vercel sign-in once for each new one.
- **Changes come only from the UI itself.** The API routes that add, refresh and remove things refuse a request sent by a page on any other origin. Old pages are on the same site as the UI, so being signed in is not enough to show that the UI made the request.
- **No writes or credentials are forwarded.** Wayback refuses every method other than `GET`, `HEAD` and `OPTIONS`, never sends the visitor's cookies or `Authorization` to an old deployment, and drops cookies that an old page or API response tries to set. Run `pnpm wayback writes my-project on` only if you trust every historical deployment with visitor credentials and live data. Restore the default with `pnpm wayback writes my-project off`. Check the setting with `pnpm wayback list`. Read-only mode lowers the risk of old code changing today's data. It does not remove it: see "Not a sandbox" below.
- **Retention is respected.** Wayback rewrites to deployments and never aliases them, so it does not keep a deployment alive past its retention policy.
- **Secrets stay server-side.** Bypass secrets live in the private Blob store and are never sent to the browser.

## Limits

- **Old code runs against today's backends.** A deployment keeps the environment variables it was built with and talks to current data. Static and prerendered pages are reliable; dynamic pages are best-effort, and ISR pages can regenerate with current data.
- **Not a sandbox.** Three things are outside the router's control:
  - A `GET` handler in old code that changes data will still run, anonymously.
  - Scripts on an old page run in the visitor's browser and can call production, or any other origin, directly.
  - Static sub-resources are passed through untouched, so a `Set-Cookie` on an image or script response is not removed.
- **Old pages share a site with the Wayback UI, and with each other.** Dated hostnames are subdomains of the Wayback domain, so a script on one project's old page can set cookies that another project's old page, or the UI, will see. The router never forwards cookies to a deployment, and every route in the UI that changes something refuses requests from another origin, so this has no effect by default. Put the UI on a different domain from the dated hostnames if you want them apart.
- **Own-domain hostnames are same-site with production.** A project added with `--own-domain` has old pages on subdomains of its production domain. Scripts there can read and set cookies scoped to the parent domain, and the browser sends those cookies with requests the page makes to production. For a site with no logins this hardly matters. For one with sessions scoped to the parent domain, use only the shared form.
- **Hostname-dependent apps.** The deployment sees its own `*.vercel.app` host, not the production host. Apps that choose a tenant from the hostname need their own handling.
- **History before install is approximate.** Backfill uses each deployment's alias time and cannot see earlier rollbacks. After install, the webhook records them exactly. The timeline says which is which for the moment you pick: "recorded live", "backfilled", or "start approximate" for a change Wayback only noticed afterwards.
- **Rolling releases are not modelled.** During a rolling release, the ledger shows only the deployment that was promoted.

## Development

```bash
pnpm test        # unit tests
pnpm typecheck
pnpm lint
pnpm dev
```

The routing logic is in `lib/router.ts` and has no Next.js imports, so it is tested with plain `Request` objects. The rest of the logic is in pure modules with tests of their own:

| Module | What it holds |
| --- | --- |
| `lib/when.ts` | Parsing the "when" label and splitting a hostname |
| `lib/address.ts` | The two forms of address, and a project's label on the shared domain |
| `lib/ledger.ts` | Which deployment was live when |
| `lib/cas.ts` | Conditional writes with retry |
| `lib/timeline.ts` | Time math for the timeline |

`lib/store.ts` is the only module that reads or writes Blob, and `lib/vercel.ts` the only one that calls the Vercel API.
