# Migration acceptance snapshot

Current rollout update: the user explicitly requested SDK as the default after
the local pilot. New-run configuration and registry now default to openai-agents,
including unset/blank AGENT_RUNTIME; .env.example and the local server .env use
openai-agents. Historical missing checkpoint metadata still resolves legacy,
and existing runs keep their persisted runtime. A full local watcher restart
was required because its inherited environment retained legacy despite code
reload. Actual HTTP verification on a nonpilot organization returned 202 and
run 474640d7-06ca-4224-948c-4e86e0a0dd71 completed through the worker with
runtime=openai-agents, persistent=true and a final message. Fresh-process
configuration resolves all 24 local organizations to SDK. No production host
was deployed. Server suite: 207 pass/0 fail, 682 assertions; typecheck and full
PostgreSQL recovery/server-worker restart/rollback smoke pass.

The paired benchmark's Plan median latency increase of 19.2% remains under
investigation. The user-directed default change does not erase that finding or
establish completion of stabilization/legacy cleanup. Earlier pilot-only notes
below describe the pre-default stage and are superseded by this update.

Latest approval UI evidence: `smoke:browser openai-agents --approval` passes in
Edge with disposable PostgreSQL, scripted provider and memory workspace. It
selects a dedicated fixture agent, waits for mode/model options, sends a patch
request, observes pending approval and proposal file list, verifies no source
artifact exists before consent, clicks Setujui dan jalankan, then observes the
artifact and resumed final response. This verifies the happy-path approval UI;
concurrent requests/crash recovery retain their separate HTTP/DB tests.
The same command now also tests rejection: the exact Tolak button is clicked,
the rejected confirmation loses decision controls, and reloading/reselecting
the fixture agent restores that rejected status. PostgreSQL assertions confirm
one rejected approval, null executed_at, execution_uncertain=false and no
rejected.ts artifact. Edge + disposable PostgreSQL + scripted model/memory
workspace passed on 30 December 2026. Initial harness attempts selected the diff
expander and then the default agent after reload; selectors/readiness were fixed.
Expiry also passes in the same Edge command: a new proposal is first observed
pending, then a fixture callback ages only that temporary approval's expires_at.
The normal application GET route expires it on reload; the fixture does not set
approval status or cancel the run itself. The expired confirmation has no
decision controls. Database assertions verify one expired review with null
executed_at, execution_uncertain=false, a cancelled owning run with reason
approval_expired, and no expired.ts artifact. This verifies the deadline boundary
without waiting the real review interval. Reload resets reasoning to auto;
the fixture restores high before the next scripted request.
--approval and --daytona are separate fixture modes. Dummy workspace activation
is delayed until the repository request so it cannot start cloud preview calls.

Latest live preview evidence: `bun run --cwd apps/server smoke:browser
openai-agents --daytona` passes with real Edge, temporary PostgreSQL and Daytona
sandboxes, scripted model. Preview iframe appears, its signed URL returns HTTP
success and expected project text, and closing the panel leaves chat available.
The same invocation passes SDK clarification/Stop/reconnect and repository
approval HTTP scenarios. Repository approval via HTTP is not approval-button/diff
UI acceptance; that is covered separately by the memory approval scenario above. Launcher defaults remain offline unless the
explicit --daytona flag is passed and DAYTONA_API_KEY exists.

Evidence as of 30 December 2026. Changes are local; no commit/push or production
promotion is implied. SDK-15 remains In Progress pending the gates below.

| Requirement | Evidence | Remaining scope |
| --- | --- | --- |
| Schema deployment | Application DB migrations 018–025 committed atomically; 13 columns, RLS+policy metadata on 5 new tables and 8 ready/valid indexes verified | Structural checks do not certify predicates, role bypass or full definitions |
| Backup | `apps/server/kataku-backup-2026-12-30T14-01-17-384Z.dump`; archive listing, complete SQL extraction and isolated full restore pass | Application DB was not modified by restore drill |
| Legacy recovery inventory | Active legacy=0, recovery candidates=0 after migration 024 applied old Stop requests | Continue observation during stabilization |
| Recovery/rollback | `smoke:sdk-recovery` passes on disposable PostgreSQL, full server/worker restart, pilot selection, rollback for new runs, single dispatch/publication | Production pilot/rolling deployment not verified |
| Chat/artifacts | HTTP and Edge browser smoke pass on legacy/SDK with disposable PostgreSQL/scripted provider | Production task cohort not covered |
| Repository approval | `ARTIFACT_SMOKE_DAYTONA=1` artifacts smoke passes on both runtimes, real Daytona sandbox/files and scripted model | Long-running production workload not covered |
| Daytona lifecycle | Real command/stream/abort/preview 200; workspace file/patch/git/stop/reopen/destroy pass | Intermittent workspace creation backend failure observed on an earlier run |
| Custom provider | Existing configured credential and latest supplied account token smoke pass; 5 live fixture runs/runtime complete, identical request/tool counts | Small sample, no production cohort; latest token tested transiently, not persisted |
| OpenAI direct provider | Configured credential rejected | Valid direct OpenAI credential required if this provider is in promotion scope |
| Frontend | Typecheck, 13 unit tests, production build, legacy/SDK Edge smoke, SDK clarification/Stop/reconnect, approval/rejection/expiry and real Daytona preview pass | Existing >500kB chunk warning; production pilot not covered |
| Operator metrics | Read-only snapshot CLI works on migrated application DB; checkpoint errors emit sanitized JSON | Dedicated persisted checkpoint error counter remains unknown/null |

Native Computer Use host is unavailable. The user explicitly authorized Edge
headless/CDP, and the project browser harness has now run successfully on both
runtimes. Artifact create/revise/view/download/attach/upload, first visible text
before completion, one final response, mobile picker keyboard/focus, and SDK
clarification reload/resume pass. Additional SDK scenarios verify Stop/reconnect,
approval happy path and live preview as detailed above.

SDK Stop/reconnect scenarios now pass: Stop during a delayed provider response,
wait beyond its completion boundary, reload without the forbidden late answer;
then start a new streamed run, reload while active and observe one final answer.
Database assertions confirm exactly one stopped run with status cancelled and
one reconnect run completed with an assistant_message_id. The cancelled HTTP
attempt originally logged lease_lost after Stop invalidated ownership; cancellation
remained persisted and later output did not overwrite it. This finding is now
fixed: only when a scoped database read confirms cancelled/user_stop with
stop_requested_at does the inline HTTP request return structured cancellation.
Lease replacement and other recovery failures retain their error path. Browser
regression asserts HTTP 200 cancelled, no chat HTTP 500, persisted cancellation,
and reconnect completion; the suite and typecheck pass.

VS Code developer alternative (PowerShell from repository root):

```powershell
bun run --cwd apps/web build
bun run --cwd apps/server smoke:browser openai-agents
bun run --cwd apps/server smoke:browser legacy
```

The developer-invoked command detects installed Edge/Chrome (or accepts
ARTIFACT_SMOKE_BROWSER), uses a disposable browser profile and PostgreSQL
database, and uses scripted models without Daytona or live provider calls.
Chromium sandbox remains enabled. Both commands have passed in this agent
session with explicit user authorization. The UI scenarios cover
artifact version/view/download/attach/upload, mode/reasoning selection, streamed
answer replacement and 360px picker keyboard/focus behavior. SDK additionally
covers clarification reload/resume, Stop/reconnect and approval happy path.

An additional SDK clarification scenario is now prepared in the browser harness:
QuestionForm appears, survives reload, no unexpected artifact exists before the
answer, and submitting the answer produces a finalized response. This scenario
has passed in Edge headless, together with Stop/reconnect.

Do not remove legacy dispatch or make SDK the production default until acceptance,
pilot and rollout approval are recorded. Configuration remains independently
controlled by `AGENT_RUNTIME`, `AGENT_SDK_PILOT_ORG_IDS`, and
`AGENT_PERSISTENT_ENABLED`; tracing remains disabled by default.

Detailed local reports: `docs/sdk13-acceptance-runbook.md`,
`docs/sdk14-benchmark-observability.md`, `docs/sdk15-stabilization-audit.md`.
These docs are Git-ignored by the existing repository configuration; this tracked
source-directory snapshot provides a reviewable pointer without changing ignore rules.
