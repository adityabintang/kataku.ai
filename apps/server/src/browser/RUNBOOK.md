# Browser staging and rollback

Prepared for [BB-15](https://trello.com/c/WBBm4R9M). [Local evidence/UAT](README.md) covers real development Daytona/R2/model services. External staging has not been deployed. BB-15 stays in review until isolated staging UAT and owner release decision exist. Production is not authorized.

## Prepare isolated staging

1. Select isolated application, PostgreSQL, private R2 bucket and Daytona development project. Do not reuse production or modify existing sandboxes. Record operator/date, application revision, migration, image names/IDs, controller manifest and effective nonsecret config. Keep credentials in environment/secret manager, never Trello/logs.
2. Back up staging DB through the existing process, apply migrations (`bun run db:migrate` from `apps/server`). Migration 026 is additive; retain it during rollback for history and cleanup. Coding Agent remains on SDK 0.227.3; browser alone uses SDK 2.24.0.
3. Verify the intended project through official Daytona v2 SDK. Local disposable authorization is for `default`; it does not authorize remote staging infrastructure or billing changes. Use a browser-only key where possible. Never smoke-test unknown existing resources.
4. Confirm R2 r2.dev disabled, no public custom domain, anonymous S3 reads denied. Only then set `BROWSER_R2_PRIVATE_CONFIRMED=true`. Use dedicated bucket/backend-only object credentials. Keep these settings for historical reads after rollback.
5. Pin matching code and images: Light `kataku-browser-light-sdk2-v6` / `img_Kgnx8sW8aSiZEt2DAZL185`; Full `kataku-browser-full-sdk2-v6` / `img_J2cLXoJFftVC3qgLLvVWqC`. Manifest `ececd76bd72c994f7cd6ac04a7f637c14a521457edd6d8272f32ec650b414d51`. Setup retains named images and removes verification VMs. Never bypass manifest checks for older images.

## Enable and validate

Keep committed/default flags false. Configure only the isolated staging process, then restart its server/workers through the existing process manager:

```dotenv
BROWSER_ENABLED=true
BROWSER_FALLBACK_ENABLED=false
DAYTONA_BROWSER_LIGHT_SNAPSHOT=kataku-browser-light-sdk2-v6
DAYTONA_BROWSER_FULL_SNAPSHOT=kataku-browser-full-sdk2-v6
BROWSER_R2_ENDPOINT=https://<account>.r2.cloudflarestorage.com
BROWSER_R2_BUCKET=<private-staging-bucket>
BROWSER_R2_PRIVATE_CONFIRMED=true
```

Set `DAYTONA_BROWSER_V2_API_KEY` (or intentionally shared `DAYTONA_API_KEY`) securely. Do not alter Coding Agent `DAYTONA_API_URL`; browser `DAYTONA_V2_API_URL` is optional and HTTPS. Confirm exact R2 credential variable names against `.env.example` before configuring another environment.

Run root typecheck/build and server/web tests, then README manual UAT with a dedicated staging user/org/chat. Local smoke scripts intentionally reject non-loopback DBs; do not remove their guard for remote staging. Use its UI/API and isolated fixtures instead. Model must not execute JS, log in, submit forms or transfer site files. Authenticated download of Kataku-generated PNG is supported.

Before public browsing confirm applied deny-all networking, renderer isolation, private CDP, tenant fences and cleanup. A failed gate stops rollout. Verify Tavily → HTTP → Blood, correct sources, persisted screenshot desktop/mobile UI, auth negatives, stop and restart. For optional fallback drill only, enable fallback/restart and fail an owned test engine: one switch, no click replay; then restore false. Never kill arbitrary processes.

Record sanitized error codes, engine/fallback counts, provisioning/action time, allocation, lifetime and confirmed cleanup; no page bodies/credentials/private addresses. Six local benchmark samples are only a baseline; measure actual staging billing/model/R2/image storage separately.

## Rollback drill / incident

1. Set both flags false, restart server/workers. New browser provisioning stops; existing legacy HTTP/Tavily remain. No down migration.
2. Keep Daytona cleanup credentials and private R2 history settings. Scheduler calls `sweepBrowserSessionsIfPresent()` even flag off, marks active sessions closing, deletes label-matching resources and confirms deletion. Wait for no active/pending session. Unknown accepted creates can require at least 120 seconds plus provider consistency/retries; never erase pending records early.
3. If scheduler is unavailable, invoke the same helpers in trusted backend administration: import/await `sweepBrowserSessionsIfPresent` from `src/browser/cleanup`, `sweepBrowserScreenshots` from `src/browser/screenshots`, then `sql.end()` from `src/db`. Screenshot sweep needs private R2 config. Recheck retries; do not delete metadata to hide failed cleanup.
4. Verify owner-only historical PNG access with flag off; ordinary chat, Tavily and legacy HTTP work without new VMs. Export evidence, delete only dedicated test chats, sweep object cleanup, confirm remote GET 404 and empty pending queue.
5. Restore a previous reviewed **code + image pair** initially flag off when code rollback is needed. Earlier images are retained; current v6 code deliberately rejects a v5 manifest. Preserve migration/history compatibility and Coding Agent/legacy resources. External previous-pair restoration drill remains pending.

Read-only checks from the owning backend environment:

```sql
SELECT status, count(*) FROM browser_sessions GROUP BY status;
SELECT id, sandbox_id, cleanup_attempts, cleanup_retry_at
FROM browser_sessions WHERE status <> 'closed';
SELECT count(*) AS pending_object_cleanup FROM browser_screenshot_cleanup;
```

Cross-check test-owned IDs using Daytona v2; search listings may lag. Cleanup requires matching app/purpose/session/tenant/run labels. Preserve unrelated resources. Versioned implementation images and durable tombstones follow normal retention/rollback policy; they are not disposable test VMs.

## Abort / go-no-go

Immediately disable for network/TLS/CDP escape, tenant image leak, unauthorized action, stale-owner write/delete, unbounded fallback, public screenshot or persistent cleanup failure. Preserve sanitized IDs/timing; never bypass a failed gate.

Go requires isolated staging UAT, rollback evidence, reviewed revision/image pair, no test-resource leak and explicit owner release decision. Local implementation/typecheck/build/regressions, development-service flows and flag-off cleanup/history drill pass. External staging, previous code/image restoration and production approval are **pending**. This document grants no deployment authorization.
