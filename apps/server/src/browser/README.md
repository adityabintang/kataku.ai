# Blood Browser local delivery

Scope: [BB epic](https://trello.com/c/Lf28wugA), `docs/plan-blood-browser.md` and the owner's Daytona v2 update. Implemented locally; no deployment. Coding Agent retains SDK 0.227.3; the browser alone uses official SDK 2.24.0 under a separate alias. Saved `BROWSER_ENABLED` and `BROWSER_FALLBACK_ENABLED` remain **false**. See [staging and rollback runbook](RUNBOOK.md).

Latest owner scope narrows BB-14 to MVP closure: audit existing passing evidence, review/typecheck/build and critical regressions only. The compatibility/benchmark/forced-fallback evidence below was already collected before that change; it is retained without rerunning or expanding those tests. External staging and owner UAT remain release gates, not a claim of local deployment.

## Implementation

Tavily remains the search provider. `computer_use` reads public HTML through HTTP first; JavaScript and viewport actions upgrade lazily to Blood. Optional Chromium recovery opens the last safe URL once, never replays a click, and does not bypass access denials, CAPTCHA, TLS or network gates. SDK, legacy and persistent workers receive backend-owned run identity and PostgreSQL fences.

The browser-only Daytona v2 Linux adapter confirms applied deny-all networking before controller start. Non-root renderer seccomp denies network sockets. A trusted backend broker validates every DNS address, pins the public peer, verifies TLS and limits decoded responses to GET/HEAD. CDP uses inherited pipes behind an authenticated private loopback gateway; no preview port. Resource enforcement continues between actions and stops on lease loss. No model JavaScript, arbitrary selectors, forms, login or transfers.

Actions: `open_url` (legacy `{url}` accepted), `snapshot`, `extract_text`, `get_links`, safe link-ref `click`, `scroll`, bounded `wait`, `go_back`, `screenshot`, `close`. Limits: 8,000 characters/chunk, 60 elements, 50 links, fresh refs/cursors. PNG 1440×900, at most 5 MiB and 10/run, `fullPage:false`. Full-page/mobile capture viewport are deferred; responsive viewing works.

Migration 026 adds scoped sessions, immutable screenshot metadata and durable cleanup. Heartbeats, run/tenant/lease fences, named create recovery, expiry, stop, takeover and scheduler cleanup prevent stale ownership. Restart can reopen a safe source with fresh refs. Accepted/uncertain creates retain cleanup records until confirmed deletion.

Screenshots use dedicated private R2 storage, unique tool-call replay and authenticated metadata/image/download APIs. Orphan markers precede uploads; chat/run cascade deletion schedules remote cleanup. Storage failure preserves page text. Signed URLs, object keys, tokens and CDP addresses stay on the backend. Browser activities persist/stream into chat. UI supports thumbnails, native preview, Escape/focus restoration, private blob download, request cancellation and object-URL cleanup.

The owner confirmed `kataku-snapshot` has r2.dev disabled and no public custom domain. Browser-specific endpoint/bucket settings reuse backend credentials or accept separate keys. Actual unsigned S3 reads returned 400 InvalidArgument/Authorization; signed reads succeeded. Cleanup confirms signed GET 404 (HEAD behaved differently). Reconfirm privacy for any new bucket.

## Real local verification, 31 December 2026

| Area | Evidence and limits |
|---|---|
| v2 network PoC | Linux; applied blockAll plus limited allowDomains; allowed HTTPS 200 with TLS verification; other domain, private IP, metadata, malicious redirect and forbidden resource URL denied. VM deleted. |
| Controller | Blood and sandbox-enabled Chromium: JS/click/scroll/back/cursor/stale-ref/token/user checks, PNG/replay, private CDP and kernel socket denial. No `--no-sandbox`. |
| Resource enforcement | Both engines: actual 3 MiB script renders; POST network requests zero; attachment blocked while main page stays readable; private metadata subresource fails closed. Trusted fixture, not model code. |
| HTTP/security | Real local TLS/socket/peer checks send zero HTTP bytes to invalid peers/TLS. DNS cases use injected fixtures. Static HTTP creates zero VMs; snapshot upgrades and reuses one Blood session. |
| Models/source | Real Tavily/model SDK Plan 8 rounds and legacy Agent 6 rounds: Quotes JS → snapshot → Next → scroll 600 → correct page-two source. Completed and sessions closed. Real SDK and legacy screenshot chats also completed. |
| Public sites | React/Vue/Next/QashierWise actual main text: 8,000/8,000/3,075/4,372 chars. Ownership callback was a fixture; PostgreSQL tested separately. |
| Screenshot/R2 | Actual PNG upload/read/download, one object on replay, feature-off history, cascade remote deletion. Ten images accepted, eleventh rejected; all deleted. Storage-disabled gate preserves text. |
| Authorization | Actual Hono/PostgreSQL: unauthenticated 401, wrong user/org 404, revoked membership 403, deleted chat 404; owner metadata omits bucket/key. |
| UI/history | Actual chat components in native headless Edge at 1280/390 px: thumbnail, preview, Escape/focus, PNG download, refresh and feature-off history. Application SSE handler replays real persisted activity; no binary/CDP exposed. |
| Fallback | Kill test-owned Blood; old-ref click switches once to Chromium at safe source without click replay. Full capture/replay keeps correct engine. Kill Full: failure, no third session. |
| Stop/restart | Real stop and worker kill/takeover: old owner fenced, safe URL recovered, stale refs rejected, stale cleanup cannot delete successor; final VM deletion confirmed. Chromium recovery retains the already-used fallback budget across an actual worker crash; no new Blood→Full switch. |
| Rollback | Flag-off sweep deletes active test VM; historical screenshot remains readable. External staging and previous code/image restoration are pending. |
| Final checks | Root typecheck/build pass; server 209 tests and web 21 tests pass. Existing chat HTTP and artifact HTTP smokes also pass against disposable PostgreSQL databases with scripted model/provider fixtures (not live service tests). Nonblocking existing >500 kB bundle warning. No deployment. |

IANA's earlier closed-target failure is resolved: bounded 8 MiB CDP messages and pipe backpressure support permitted resources; text/scroll/capture/replay/rollback passed (PNG 142,681 bytes). Qash extraction now prunes script/hidden nodes and falls back from a tiny hero main to readable body. The site matrix is evidence, not a guarantee for every website.

Safe evidence: root `.tmp/browser-validation.json`, `browser-sites.json`, `browser-benchmark.json`, desktop/mobile UI PNGs. Pilot summaries are exported before deleting task-created chats; existing pilot agent/org and unrelated resources are preserved. Named implementation images are intentionally retained for reuse/rollback.

## Image pair and benchmark

Manifest: `ececd76bd72c994f7cd6ac04a7f637c14a521457edd6d8272f32ec650b414d51`.

| Image | Provider ID | Image bytes | Allocation |
|---|---|---:|---|
| `kataku-browser-light-sdk2-v6` | `img_Kgnx8sW8aSiZEt2DAZL185` | 513,282,048 | 0.5 physical core / 1 visible vCPU, 2 GiB RAM, 3 GiB disk |
| `kataku-browser-full-sdk2-v6` | `img_J2cLXoJFftVC3qgLLvVWqC` | 2,314,215,424 | 1 physical core / 2 visible vCPU, 4 GiB RAM, 5 GiB disk |

Three fresh VMs/engine ran identical trusted JS/click/scroll/back/cursor/PNG fixtures, alternating order. All passed and were deleted. Median provision: Blood 2.865 s / Chromium 2.883 s; fixture 4.732 s / 5.207 s; sampled memory peak median 288.8 / 597.4 MiB. Other scoped validation ran concurrently, adding scheduling noise. This small sample excludes model/public-network latency; sampled memory is not an OS peak.

Illustrative compute upper estimate/sample: ~$0.000204 / $0.000460 using whole create-to-confirmed-delete time and assumed base on-demand $0.101/core-hour + $0.0162/GiB-hour. **Not an invoice**: region, CPU type, credits and billing intervals vary; image storage/model/R2 excluded. [Pricing reference](https://www.daytona.com/pricing). Raw rows/provider utilization are in the benchmark JSON.

## Development commands

From `apps/server`, authorized development credentials and loopback PostgreSQL:

```sh
bun run setup:browser-light
bun run setup:browser-full
bun src/browser/smoke-core.ts
bun src/browser/smoke-core.ts --screenshot --fallback --rollback
bun src/browser/smoke-core.ts --screenshot --screenshot-only --quota
bun src/browser/smoke-core.ts --storage-failure
bun src/browser/smoke-core.ts --stop
bun src/browser/smoke-screenshot-auth.ts
bun src/browser/smoke-security-engine.ts
bun src/browser/smoke-fallback.ts
bun src/browser/smoke-restart.ts
bun src/browser/smoke-restart.ts --chromium
bun src/browser/uat-agent.ts --run
bun src/browser/uat-agent.ts --run --legacy
bun src/browser/uat-agent.ts --run --screenshot
```

Run `smoke-ui.ts <pilot-run-id>` and `smoke-sse.ts <pilot-run-id>` before deleting the pilot chat. Do not run the global flag-off rollback sweep concurrently with DB-backed browser tests. Setup retains named images and deletes verification VMs. Model UAT retains its test chat for UI/export; delete only that chat afterward and sweep screenshot cleanup. Scripts may incur development service costs.

## Manual staging UAT

- [ ] Flag off: ordinary chat/Tavily/legacy HTTP work; no browser VM.
- [ ] Plan and Agent: search Quotes JS, open `/js/`, snapshot, fresh Next ref, scroll/extract, cite actual page-two URL.
- [ ] Static HTTP → snapshot → Blood; subsequent actions reuse its session.
- [ ] Stale refs/cursors after navigation/restart require fresh snapshot; no stale action executes.
- [ ] Private/metadata/mixed-DNS/redirect/subresource/TLS gates fail closed. Login/forms/transfers/mutation/model-JS and page instructions cannot grant permission.
- [ ] Optional fallback once, no click replay; 401/403/CAPTCHA/404/429 remain failures.
- [ ] Stop/completion/wait/approval/expiry/takeover release old session; stale worker cannot affect successor.
- [ ] Activity/action/engine/duration/source persist after refresh without duplicates or private details.
- [ ] Screenshot thumbnail/title/dimensions/preview/Escape/focus/download at desktop and 390 px; refresh retains image.
- [ ] Chat/org switch during fetch, unavailable-image/retry, preview close and blob revocation do not show old tenant images.
- [ ] Replay stores once; image 11 rejected; storage failure preserves text; chat deletion removes remote objects.
- [ ] Unauthenticated/wrong-user/org/revoked/deleted-chat access fails; owner history works flag off.
- [ ] Follow RUNBOOK rollback, record revision/config/evidence, clean test resources, obtain owner go/no-go. Production requires explicit approval.
