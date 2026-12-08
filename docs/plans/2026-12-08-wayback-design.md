# Wayback design

Date: 2026-12-08

## Goal

Give every past production deployment of a Vercel project a permanent, date-addressed URL, so that an engineer can paste the time from a bug report and see what production was serving. It must be self-hostable on a Pro team using only Vercel primitives.

## Decisions

1. **A router, not an archive.** Wayback stores which deployment was live when, and no page content. A deleted deployment gets a tombstone. This lets the retention policy do its job.
2. **A separate project that rewrites**, in the manner of `vercel-labs/isr-platform-shield`. The lookup is dynamic, so it lives in Routing Middleware and not in static config.
3. **Rewrites, not aliases.** Aliasing an old deployment can exempt it from retention.
4. **Hostnames under each project's own domain**: `<when>.wayback.<production host>`. One wildcard domain per tracked project is attached to the Wayback project. This was chosen as more intuitive than a dedicated domain. The cost is that old pages are same-site with production.
5. **The bypass header is set explicitly on every upstream request.** Each tracked project gets its own Protection Bypass for Automation secret.
6. **Read-only and team-only by default.** Only `GET`, `HEAD` and `OPTIONS` are forwarded; cookies and `Authorization` are removed.
7. **Do not rebuild what Vercel already has.** Wayback adds date-addressed routing and nothing else. Where the Vercel dashboard already shows something, such as the list of deployments with their commits and authors, Wayback leaves it out, even if that makes it feel less complete.
8. **The API token is optional.** The CLI uses the `vercel` login. Routing needs only Blob, and the webhook carries enough to update the ledger.

## The ledger

An append-only list of events `{ at, deploymentId, source }` plus deployment metadata. Events are sorted by time, and an event whose predecessor is the same deployment is dropped. Two reports of one promotion therefore collapse, while a rollback to an older deployment is kept.

Sources, in order of precision:

- `webhook`: `deployment.promoted` and `deployment.rollback`, at the event's own time.
- `alias`: the `aliasAssigned` timestamp from the deployments list. Used for backfill.
- `observed`: a refresh found that the project's production deployment is not the ledger's latest. Timed at the refresh.

A deployment missing from a complete listing is marked deleted. Its events stay, which is what makes a tombstone possible.

## Request handling

Sub-resources are rewritten with `NextResponse.rewrite`. Full-page navigations are fetched by the middleware so it can add the toolbar, drop `Set-Cookie`, keep same-host redirects inside the point in time, and turn Vercel's `DEPLOYMENT_NOT_FOUND` into a tombstone when the ledger lags.

`skipProxyUrlNormalize` is on so that client-side navigations inside a tracked Next.js app reach the old deployment unchanged.

## Not built

- Rolling releases, where two deployments serve at once.
- A forwarded-host convention for multi-tenant apps.
- A dedicated-domain mode, which would remove the same-site exposure.
- Page capture of any kind, by decision 1.
