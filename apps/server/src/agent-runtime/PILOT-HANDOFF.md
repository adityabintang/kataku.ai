# SDK pilot decision handoff

## Current decision: SDK default

The user subsequently instructed "SDK harusnya jadi defaultnya". This supersedes
the pilot-only configuration described historically below. Code new-run and
registry defaults, .env.example, and local apps/server/.env now select
AGENT_RUNTIME=openai-agents. Missing historical runtime metadata still maps to
legacy; explicit AGENT_RUNTIME=legacy remains the rollback option. The local
watcher was fully restarted to clear inherited legacy environment. HTTP/worker
verification in a nonpilot org completed SDK run
474640d7-06ca-4224-948c-4e86e0a0dd71; fresh configuration resolves all 24 local
orgs to SDK. No production host deployment occurred. 207 server tests (682
assertions), typecheck, and full PostgreSQL recovery/rollback smoke pass.
The +19.2% Plan latency investigation remains open; SDK-15 stays In Progress
for stabilization and conditional legacy cleanup. The initial stale-watcher
verification created one legitimate legacy run, which keeps its original runtime.

### Plan latency investigation result

`benchmark-local-pilot.ts --run --profile-plan --save-report` adds a process-local
wrapper around the existing custom provider, forwarding all arguments unchanged
and timing its boundary. It never logs prompts/keys or changes the running
server's registry. Five new alternating pairs completed, each with two model
requests, one tool and byte-exact artifact content. SDK median was 2614 ms,
legacy 2910 ms (-10.17%); tokens 3593/3609 (-0.44%). The earlier +19.2% result
is preserved in local-pilot-benchmark.json; the profiled batch is separately
stored in local-pilot-profile.json, not substituted for the earlier result.

Median provider-boundary duration was 2562 ms SDK versus 2893 ms legacy;
recorded model phase 2565/2896 ms. Outside-model median was 92/14 ms. Thus an
additional roughly 78 ms is visible outside the model phase in this batch,
while model/transport duration varies by hundreds of milliseconds between
samples. The boundary includes streaming callbacks and is not pure network
latency. This second batch does not reproduce a stable >15% overall regression
and provides no basis for removing checkpoint/lease/ledger guards as an
optimization. It also cannot establish production performance. Investigation
has narrowed the original finding to sample variability plus measurable local
durability/orchestration overhead; monitor representative workloads rather than
claim a general speedup or erase the first result. SDK remains the user-directed
default. Typecheck passed after instrumentation.

The user approved a dedicated local organization. SDK Pilot was created with ID
`a5e4ad8a-8166-463b-9c05-4516380eee7d`, agent
`76c9b9a8-0a99-411e-87fb-b5aa09491ade`, same owner as the configured Cloudflare
source agent. Only encrypted credential ciphertext was copied; source org and
server .env were not modified.

`run-local-pilot.ts --run` enabled this org in its own process, asserted legacy
default for others, and ran real engine + configured Cloudflare provider:

| Scenario | Run | Result | Duration | Tokens |
| --- | --- | --- | ---: | ---: |
| Conversation | 9702d118-9c5e-45ff-9e64-f363655aefe8 | SDK completed | 1725 ms | 2681 |
| Plan | a9fe5c68-ba11-43b6-bb74-500b627308a4 | SDK completed | 5984 ms | 4155 |
| Agent | 97ac95b3-3845-4d1e-b44e-e72454d8b452 | SDK completed | 2288 ms | 7658 |

Persisted artifact verification: sdk-pilot-plan.md v1 (967 bytes) and
sdk-pilot-result.txt v1 (21 bytes), latter matches `SDK pilot artifact OK` exactly.
No workspace or shell command was requested. Process-only pilot entry is removed
when the command ends. This is initial local live-provider evidence, not a
long-duration production pilot or a promotion decision. Schema/backup and UI
evidence are documented in ACCEPTANCE.md. Typecheck passes.

Post-run audit at 2026-12-30 15:07 UTC passed using
`bun run --cwd apps/server src/agent-runtime/audit-local-pilot.ts`.
The command uses a local-only, repeatable-read, read-only transaction and does
not invoke models/tools or print content/credentials. All three runs have a
final message; five model request records use provider accounting and sum
exactly to each run's total (14,494 tokens overall). The two expected tool ledger
entries are completed; no incomplete tools, pending decisions, or mismatched
request/tool organization/user ownership were found. Each expected artifact has
one revision and valid content. This audit checks persisted ledger consistency;
it cannot independently prove absence of external side effects or establish a
production error rate from three synthetic runs.

## Live multi-turn artifact workflow

`bun run --cwd apps/server src/agent-runtime/pilot-artifact-workflow.ts --run`
creates a fresh conversation in this pilot only. It creates a profile brief,
revises the pinned document while retaining immutable version 1, then hands the
revised document to Agent mode to publish standalone HTML. Assertions check
required original/revised requirements, two document revisions, one HTML output,
and absence of scripts/external URLs in the output. It does not create a workspace.

On 30 December 2026 the first attempt encountered a retryable provider connection
failure. Recovery resumed the **same** run/checkpoint with `--resume
66fffa9d-0fdf-43db-9645-3f053575a903` after network access was available; no
replacement first-step run was created. This flag supports only an interrupted
first step and refuses conversations that already have later runs.

| Step | Run | Result | Tokens |
| --- | --- | --- | ---: |
| Brief creation/recovery | 5de1efe3-d0e9-4d6c-b4ab-ef3ab3bb5d1d | SDK completed | 4898 |
| Pinned revision | 94e8ea7e-ef58-4a17-a678-de0ca403a31f | SDK completed | 7485 |
| Revised brief to HTML | ac79cb46-367a-41d1-bac2-7789156dd619 | SDK completed | 13128 |

Workflow assertions and server typecheck passed. The revision and HTML steps took
11.1s and 12.5s; initial recovery duration was not measured by this command.
This adds live multi-turn/reference/revision/mode handoff and actual retry recovery
evidence. Approval/clarification/Stop/browser/crash tests remain the separate
scripted/real-infrastructure evidence in ACCEPTANCE.md, not live-model pilot
claims. It remains a synthetic local workload, not a production cohort.

## Persistent local pilot activated

### Paired engine benchmark, 30 December 2026

`testing/benchmark-local-pilot.ts --run` uses five samples per runtime/scenario,
fresh conversations, alternating order, the same real custom provider/agent,
fixed document/HTML tasks and actual engine/database artifact publication. Only
this local pilot org receives synthetic artifacts. Explicit legacy runtime
controls are intentional benchmark runs, not a change to org/server defaults.
`audit-local-pilot.ts` identifies those controls by their fixed benchmark prompt;
it still requires completed runs, consistent usage/ownership and settled tools.

| Scenario | Legacy median | SDK median | Latency change | Token change |
| --- | ---: | ---: | ---: | ---: |
| Plan | 2193 ms | 2614 ms | +19.20% | -0.56% |
| Agent | 2527 ms | 2636 ms | +4.31% | -0.05% |

All 20 runs completed with exactly two recorded model requests and one requested
tool; each produced one artifact revision with the expected content ignoring
trailing whitespace. Nineteen were byte exact; one SDK Plan output added a final
newline. The initial strict-byte assertion stopped the harness after that run;
`--resume` reused all ten completed Plan runs and ran only missing Agent samples.
No run was repeated to obtain a better result. Tool counts use model request
accounting for both runtimes; legacy does not use the SDK tool ledger.

Durations consistently use persisted completed_at minus created_at. Plan median
recorded model-phase time is 2161/2572 ms (legacy/SDK); median outside that phase
is 15/96 ms. Agent equivalents are 2506/2508 ms and 21/55 ms. Separate medians
are not additive. Model-phase time includes adapter work and does not isolate
provider jitter from adapter overhead. Five samples and fixed short outputs do
not establish production performance. Plan exceeds the 15% investigation
threshold, so global promotion remains withheld pending investigation.

Raw run IDs/metrics are in `testing/local-pilot-benchmark.json`. Reproduce that
report without new inference using `benchmark-local-pilot.ts --run --resume
--report-only --save-report`; report-only refuses missing samples. Postbenchmark
local ledger/accounting/artifact audit and server typecheck passed.

After explicit user approval, apps/server/.env was updated on 30 December 2026
to the configuration below. The local Bun dev server was restarted (the existing
watch runner was verified by PID/parent/command first). Existing worker remained
available. No production configuration or global runtime promotion was performed.

Use a dedicated test organization, leaving existing organizations on legacy.
Set AGENT_RUNTIME=legacy and AGENT_SDK_PILOT_ORG_IDS to the chosen organization
ID on the server process; keep tracing disabled and tool concurrency at 1.
Applied persistent local configuration:

```dotenv
AGENT_RUNTIME=legacy
AGENT_SDK_PILOT_ORG_IDS=a5e4ad8a-8166-463b-9c05-4516380eee7d
```

Verification with `run-local-pilot.ts --run --configured` passed conversation,
Plan and Agent without process runtime overrides: runs a08a6ada-d237-477c-ad3a-902c7db1fc8b,
d1f7221f-249c-4005-9454-cf0209cf76e5 and cd3d35c3-d3d2-4612-bc3a-84a1346d03cb.
The actual restarted HTTP server and existing worker were then checked using
`verify-local-pilot-server.ts --run`: HTTP 202, run
85a98834-bc1c-4746-9e68-9157720defef persisted openai-agents/persistent=true and
completed with a final message. The command uses a random five-minute local
session and deletes it afterward; it never prints the token or response content.
All 23 nonpilot organization IDs resolve legacy in a fresh configured process;
no new run was written to those organizations merely for verification. This is
configuration-resolution evidence for nonpilot orgs, not live-model tests of all
23 organizations. Global SDK promotion is outside the approved local activation.
Persistent workers remain independently controlled and must stay available for
existing persisted SDK runs through rollback.

Record the exact local commit/worktree snapshot, dependency versions, provider,
model and environment; never include credentials or signed preview URLs.
Pilot must exercise ordinary conversation, Plan and Agent with representative
tasks, including approval, clarification, stop, recovery and artifact/project
outputs. Measure completion/errors, requests/tools, usage, duration/TTFT and
retry/recovery. Existing five-sample ping benchmark is preliminary evidence,
not a representative production cohort.

Stop and investigate authorization errors, duplicate mutations, false success,
unreconciled operations or median latency/token regressions over 15%. Preserve
the run/checkpoint/ledger evidence for diagnosis without redispatching ambiguous
effects. Use metrics-status.ts for scoped operator aggregate observations.

Rollback: clear the pilot org list and retain AGENT_RUNTIME=legacy for new runs;
existing runs keep coding_runs.runtime. Keep SDK-capable workers running until
their persisted work has completed or been reconciled. Check stabilization-status
and migration-preflight after rollout changes. Do not downgrade/drop schema as
part of runtime rollback.

Production promotion and legacy removal remain separate decisions after pilot
evidence is reviewed. Existing orgs are not opted in; only the dedicated local
pilot organization is configured. SDK-15 remains open until those gates are satisfied.
