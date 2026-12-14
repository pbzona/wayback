# Wayback design

Date: 2026-12-08. Updated 2026-12-14 with decisions 9 to 12 and the revised decision 4.

## Goal

Give every past production deployment of a Vercel project a permanent, date-addressed URL, so that an engineer can paste the time from a bug report and see what production was serving. It must be self-hostable on a Pro team using only Vercel primitives.

## Decisions

1. **A router, not an archive.** Wayback stores which deployment was live when, and no page content. A deleted deployment gets a tombstone. This lets the retention policy do its job.
2. **A separate project that rewrites**, in the manner of `vercel-labs/isr-platform-shield`. The lookup is dynamic, so it lives in Routing Middleware and not in static config.
3. **Rewrites, not aliases.** Aliasing an old deployment can exempt it from retention.
4. **Hostnames on one shared domain**: `<when>--<project>.<Wayback domain>`, with hostnames under a project's own domain (`<when>.wayback.<production host>`) as a per-project option. The first version had only the own-domain form, chosen as more intuitive. It was changed for operational reasons, not security ones: a wildcard certificate covers one level, so the own-domain form needs a wildcard, a certificate and a DNS record per project, and a custom production domain. One level with a `--` separator lets a single wildcard serve every project, so adding a project touches no domain or DNS. A "when" label never contains `--`, so the first one splits the hostname. The shared domain is stored in the registry, not in an environment variable, so the router, the UI and the CLI cannot disagree about it and setting it needs no redeploy. Cookie isolation from production is a side benefit; for small personal sites the same-site exposure was judged low on its own.
5. **The bypass header is set explicitly on every upstream request.** Each tracked project gets its own Protection Bypass for Automation secret.
6. **No writes or credentials forwarded, and team-only, by default.** Only `GET`, `HEAD` and `OPTIONS` are forwarded; cookies and `Authorization` are removed from requests, and `Set-Cookie` from responses the router fetches. This is risk reduction, not a sandbox: a `GET` handler can still change data, and page scripts can call production directly.
7. **Do not rebuild what Vercel already has.** Wayback adds date-addressed routing and nothing else. Where the Vercel dashboard already shows something, such as the list of deployments with their commits and authors, Wayback leaves it out, even if that makes it feel less complete.
8. **The API token is optional.** The CLI uses the `vercel` login. Routing needs only Blob, and the webhook carries enough to update the ledger.
9. **Every write is conditional.** The ledger and registry are read, changed and written with Blob's `ifMatch` on the ETag that was read; a refused write re-applies the change to the newer version. A file of about 1 KB or more is read back with a weak ETag (`W/"..."`), which `ifMatch` never accepts, so the marker is removed first. This was found by racing writers against the real store; small test files do not show it.
10. **Links between deployments go by time, not by deployment.** The toolbar and tombstones link to the first whole second of a stretch of history (`labelForInterval`). A `dpl-<key>` link cannot tell apart the two stretches of a deployment that was rolled back to, and stepping "older" across a rollback would loop.
11. **Relative labels are entry points.** `7d-ago`, `latest` and a date that is not over resolve differently on every request, so a page load on one is redirected to the fixed address of the stretch it resolved to. Other requests on a relative label are still answered in place, for scripts.
12. **Routes that change things refuse other origins.** On the shared domain, old pages are subdomains of the UI's domain and so same-site with it. A browser attaches the visitor's sign-in cookie to same-site requests, so being signed in does not show that the UI made the request. Every mutating API route checks `Sec-Fetch-Site` and `Origin` first. Server actions already compare `Origin` with the host.

## The ledger

An append-only list of events `{ at, deploymentId, source }` plus deployment metadata. Events are sorted by time, and an event whose predecessor is the same deployment is dropped. Two reports of one promotion therefore collapse, while a rollback to an older deployment is kept.

Sources, in order of precision:

- `webhook`: `deployment.promoted` and `deployment.rollback`, at the event's own time.
- `alias`: the `aliasAssigned` timestamp from the deployments list. Used for backfill.
- `observed`: a refresh found that the project's production deployment is not the ledger's latest. Timed at the refresh.

A deployment missing from a complete listing is marked deleted. Its events stay, which is what makes a tombstone possible.

## Request handling

Static sub-resources (by `Sec-Fetch-Dest`: script, style, image, font, audio, video, track, manifest), range requests and event streams are rewritten with `NextResponse.rewrite`. A rewrite cannot remove a response header, so everything else is fetched by the middleware: full-page navigations, `fetch` and XHR calls, frames, and clients that send no fetch metadata. For those it drops `Set-Cookie`, keeps same-host redirects inside the point in time, and turns Vercel's `DEPLOYMENT_NOT_FOUND` into a tombstone when the ledger lags. Pages also get the toolbar. Fetched requests carry only headers the router built, so the removal of the visitor's cookies does not depend on how a rewrite forwards headers.

`skipProxyUrlNormalize` is on so that client-side navigations inside a tracked Next.js app reach the old deployment unchanged.

## Not built

- Rolling releases, where two deployments serve at once.
- A forwarded-host convention for multi-tenant apps.
- Moving the shared domain once it is set. Every address in use would break, so the command refuses.
- The own-domain option in the web UI's form. It is in the CLI and the API.
- Page capture of any kind, by decision 1.
