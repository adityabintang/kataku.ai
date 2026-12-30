# Historical migration implementation notes

This is an archived implementation journal, not the current operating runbook.
Statements about skipping tests, incomplete milestones and legacy defaults
describe earlier stages and are superseded. Use README.md for current behavior,
ACCEPTANCE.md for verified evidence and PILOT-HANDOFF.md for rollout history.
Old workflow instructions here are not current user requests.

Source plan: `docs/agent-sdk-migration.md`; Trello epic: https://trello.com/c/ipHN4Zex.
This file is tracked beside the implementation because `docs/` is currently Git-ignored.

## Baseline, 30 December 2026

- Initial worktree clean, branch `figma/safe-drop-6124`, HEAD `f271fae`.
- Local remote-tracking comparison: one commit ahead, seven behind
  `origin/figma/safe-drop-6124`. `git fetch --dry-run origin` succeeded without
  reporting remote updates. No merge, reset, or remote integration performed.
- Bun 1.5.0; TypeScript/Zod versions are recorded in the workspace manifests.
- Server typecheck passed. Server suite: 168 pass, zero fail, 18 files before changes.
- `smoke:chat`: passed, real temporary local PostgreSQL databases and scripted provider.
- `smoke:workspace`: passed, real Daytona sandbox; patch approval, file operations,
  command policy, tests, stop/open and destroy exercised.
- `smoke:daytona`: passed, real sandbox; stdout/stderr streaming, cancellation,
  signed preview HTTP 200 and ephemeral sandbox cleanup exercised.
- `smoke:artifacts` initially failed at the synchronous response assertion at line
  177 (`general.message` missing). The environment's persistent-worker flag was
  inherited although this fixture does not start a worker. The fixture now explicitly
  disables persistent dispatch, as `smoke:chat` already does. The rerun passed
  with a real temporary PostgreSQL database and scripted provider.
- These baseline runs do not prove a real model, SDK integration, browser behavior,
  official Daytona adapter parity, or production recovery/rollout.

Run all commands from `apps/server` (use `bun.cmd` under Windows PowerShell):

```sh
bun run typecheck
bun test
bun run smoke:chat
bun run smoke:artifacts
bun run smoke:workspace
bun run smoke:daytona
```

Database smoke scripts create/drop uniquely named databases and require local
PostgreSQL plus CREATE DATABASE permission. Daytona smoke scripts create real
sandboxes and require configured credentials. Do not point fixtures at production.

## Current ownership and contracts

| Concern | Owning source | Contract to preserve |
| --- | --- | --- |
| Chat HTTP, enqueue, direct resume | `../index.ts` | API response, organization/user access, queued vs direct dispatch |
| Conversation and delegated agents | `../engine.ts` | ProviderRegistry selection, model/key/base URL, history, child activity; ordinary chat and delegation currently have separate bounded loops |
| Plan and Coding Agent orchestration | `../coding/agent-run.ts` | `CodingAgentLoopInput`/`Result`, callbacks, terminal status, mode rules, long runs, truncated-output recovery, stall handling |
| Provider transport | `../llm.ts` | `LLMMessage`, `ToolDef`, `ToolCall`, `LLMProvider.chat`, text/reasoning callbacks, usage source, abort |
| Tool authorization and dispatch | `../engine.ts`, `../coding/tools.ts`, `../artifact-tools.ts`, `../coding/projects.ts` | Existing validation, tenant/user/project/workspace scope, dynamic tools, artifact references and revision guards |
| Approval | `../coding/approval.ts`, approval routes in `../index.ts` | Saved proposal/diff, approved/rejected/expired/cancelled states, no reapplication of an approved operation |
| Clarification | `../engine.ts`, `../coding/agent-run.ts` | Prioritize question in a mixed batch, `waiting_input`, new user turn on same run |
| Queue and recovery | `queue.ts`, `worker.ts`, `main.ts`, `types.ts` | Encrypted checkpoints, objective/history/model/mode/references, leases/version, heartbeat, retry, stop request, persistent events |
| Streaming and replay | `../coding/live.ts`, `@kataku/shared-types` RunEvent | Ordered model/tool events and call IDs; answer/reasoning deltas; persisted events, refresh/reconnect |
| UI consumers | `apps/web/src/CodingLive.tsx`, `chat/run-view.ts`, `chat/QuestionForm.tsx`, `App.tsx` | Partial/final answer, sources, reasoning, approval diff, QuestionForm, stop/resume/preview |
| Workspace and preview | `../coding/runtime.ts`, `adapters/daytona.ts`, `../coding/projects.ts`, `../coding/project-preview.ts` | Sandbox lifecycle, preview, R2 storage, revisions, workspace reattachment |

Paths are relative to this directory unless beginning with `apps/`.

## Deterministic comparison fixtures

`testing/scenarios.ts` defines final answer, streamed reasoning/answer with tool
result, approval interruption, clarification before mutation, cancellation and
provider failure. `testing/scripted-provider.ts` returns fresh per-run scripts
and captures request snapshots without retaining API keys. Unexpected model
requests or tools fail the fixture. `baseline.test.ts` exercises both runtime
implementations and history recovery after a completed tool. The independent
ordinary-chat HTTP loop and a worker restart require the HTTP/database and
persistent recovery smoke tests.

The SDK suite reuses the same scenarios to compare observable status,
content, dispatch order, history, model requests and checkpoints. Timestamps,
generated IDs and durations must be normalized before comparing activity.

## Migration gaps confirmed at the initial audit

- There is no installed Agents SDK/registry/SDK Model adapter yet.
- The persistent tool ledger currently uses the provider call ID as operation key.
  It covers coding dispatch, but project/artifact side effects also need coverage.
  Stable operation identity, pending-decision persistence, result hash/name validation
  and ambiguous-operation reconciliation are required by SDK-10/11.
- Current checkpoints do not identify their runtime or SDK version. Direct and worker
  resume must share routing metadata before SDK runs can safely be persisted.
- Document base revisions are in direct continuation but not checkpoint state;
  SDK-08/09 must preserve them across persistent recovery.
- Existing tests prove selected legacy behaviors, not acceptance of the new runtime.
  Keep SDK rollout/cleanup gates open until their required evidence exists.

## Implementation progress

SDK-02 installs exact `@openai/agents@0.25.0`, with the Bun lockfile now tracked.
The server requires Zod >=4.6.7 within major version 4 for `fromJSONSchema`.
`runtime.ts` and `registry.ts` expose the same run/resume contract for legacy and
SDK runtimes. New runs default to openai-agents; unknown runtime names fail closed.
SDK Runner uses `maxFunctionToolConcurrency: 1`, `retry.maxRetries: 0`, tracing
disabled by default and sensitive trace payloads disabled. Persistent queue
enablement remains independent. The application Plan/Agent engine now resolves
the runtime via the registry. Conversation, Plan and Agent use SDK by default;
historical runs retain their stored runtime, and missing historical metadata
continues to resolve legacy. AGENT_RUNTIME=legacy remains an explicit rollback
option for new runs. The user requested SDK as default after the local pilot;
the small paired benchmark's Plan latency regression remains under investigation.

`openai/model.ts` implements SDK Model using the existing LLMProvider only.
Messages/functions/results are translated by `openai/messages.ts`; credentials
are private per-run state and do not serialize as model properties. Reasoning
comes only from the provider. The streaming adapter propagates cancellation,
applies consumer backpressure, supports existing same-endpoint non-streaming
fallback and emits a single normalized usage record per model request. Truncated
responses currently fail closed; long-run recovery policies remain SDK-05 work.

`openai/tools.ts` keeps original JSON schemas and delegates execution to the
authorized Kataku tool runner. Schema validation happens before dispatch; the
original scoped runner retains domain validation and authorization. Zod's
JSON-schema importer is semi-experimental: dependency/lockfile versions and
schema validation tests must be checked when upgrading. SDK non-strict helper
typing assumes additionalProperties:true, so a localized type assertion retains
the actual existing false/omitted setting instead of rewriting provider schemas.

Fixtures now execute both runtime implementations and prove core status,
streaming, tool result history, clarification priority, approval pause and
cancellation parity. Native RunState approval serialization, encryption and
restoration with rebuilt context are unit-tested. End-to-end native interruption,
browser behavior, compaction and the full crash matrix remain unverified.

Migrations `018_agent_runtime.sql`, `019_agent_decisions.sql`,
`020_agent_operation_receipts.sql`, `021_coding_approval_results.sql` and
`022_agent_project_migrations.sql` and `023_coding_approval_execution_leases.sql` must be deployed
before starting this code against an existing database. They have been applied
only to temporary smoke databases in this session, not the main application
database. Migrations 022 and 023 have not been executed, including on temporary databases,
because the owner has instructed us to skip testing. Migration 018 adds runtime identity with default legacy. Runtime identity is persisted when enqueuing and loaded
from the owning run for worker/direct resume, independent of current defaults.
Checkpoint metadata includes runtime, SDK version, resume strategy and document
bases. Missing runtime remains legacy. `openai/postgres-session.ts` reuses encrypted
checkpoints with tenant, lease owner/version/expiry and checkpoint version checks.
Committed Session items are append bases; in-flight round history is a recovery
boundary, preventing duplicate tool results. Approval/clarification input updates
invalidate stale Session items before history resume.

`bun run smoke:sdk-recovery` uses an isolated real PostgreSQL database plus scripted
models. It passed runtime routing through rollback, a two-worker claim race,
completed-tool history recovery across replacement workers, one copy of history,
and rejected stale version, expired lease and wrong-tenant writes. It also verifies
saved decision recovery, result reuse under a changed provider call ID, canonical
argument signatures, mismatch rejection, and pausing an injected ambiguous effect
without invoking the next tool or model. These are exception/boundary injections
with real PostgreSQL, not an OS process kill or real Daytona crash.

HTTP `smoke:chat` passes with legacy and SDK; SDK `smoke:artifacts` also passes.
These use real temporary PostgreSQL databases and scripted providers. Chat smoke
additionally verifies worker retry after a 503 and terminal 403 without retry.
Real custom-provider Runner smoke passed; the configured real OpenAI credential
was rejected as invalid, so its acceptance remains blocked. The latest complete
server suite before testing was skipped passed 206 tests in 26 files, with workspace
typecheck passing. Those results predate migration 022 and its integration; they
do not validate the current migration draft/commit or publication implementation.

## Durable decisions and operation inventory (SDK-10)

`postgres-decisions.ts` saves each accepted model response and its complete selected
tool batch in `agent_run_decisions` before SDK tool dispatch. The encrypted payload
includes the history from before the decision. Exactly one pending decision per
run is permitted. A retry restores that history/decision before requesting a new
model response; after all tool results and the round checkpoint are persisted,
the decision is completed. Pending history overrides a newer round checkpoint
when recovering a crash between checkpoint and decision completion. Session's
per-attempt append base follows this boundary, avoiding duplicate messages.

An operation key is `(run ID, persisted step number, position in the tool batch)`.
Provider call IDs remain correlation data. Names and canonical argument hashes
must match both the stored decision and the ledger before encrypted completed
results can be reused. The old unique provider-call-ID constraint is replaced by
a non-unique lookup index, allowing genuine new steps to reuse a provider ID.
Status and encrypted result/recovery metadata commit in one PostgreSQL transaction.
Inline ownership uses the run version; persistent ownership also requires the
current lease owner/version/expiry. Resume advances the inline fence version.

All SDK tools invoke the existing scoped dispatcher through this ledger boundary:

| Tool category | Protected boundary |
| --- | --- |
| Documents and standalone files | `save_document`, `save_output_file`; result and artifact/document revision references are restored on reuse |
| Projects | `start_project`, project `apply_patch`, and available project tools; their compound artifact publication is inside the invocation boundary |
| Workspace | create/open/stop/destroy, `apply_patch`, `command_run`, `git_commit`, `git_push`; completed context can reattach the saved workspace without creating another |
| Built-ins | memory writes, skill installation, scheduling, shell approval proposal creation, and parent delegation invocation |
| Progress and reads | plan/todo updates and available read/research tools also pass through the same boundary |

Mode and permission checks still happen in the scoped dispatcher and schema/tool
adapter. Recovered artifact references are checked against current user/org access;
projects must still belong to the conversation. Parent delegation is one compound
operation here; migrating the existing child loop is still SDK-04 work. The legacy
runtime retains its old dispatch path, with added stored name/hash validation.
Applying an approval in the approval service remains separate SDK-07/11 work.

A running/uncertain ledger entry without a definitive result pauses recovery.
It never authorizes another dispatch merely because a provider produced a new
call ID. Current code does not claim exactly-once behavior for external effects.
Receipt-based reconciliation is described below. SDK errors may wrap exceptions in `.error`, not `.cause`;
recovery pause detection checks both while preventing cycles.

The HTTP smoke injects failure after saving a real artifact, its ledger result and
round checkpoint, then resumes the same run through the persistent worker. It
asserts one artifact revision, output linked to the final answer, two actual model
requests and exactly 175 provider tokens across recovery. The model accounting
table's unique decision ID prevents double counting. `finishRun` preserves recorded
usage when a failed attempt has no new usage payload.

## Transactional receipts and crash recovery (SDK-11, in progress)

`operation-context.ts` carries an operation identity through asynchronous domain
calls. Artifact/project mutations acquire the current run fence before domain row
locks. Their encrypted receipts commit in the same transaction as the resource.
Tenant, owner/version, unexpired lease and stop status must still match at commit.
`reconcile-effects.ts` only reconstructs a lost result when this proof and the
currently authorized resource agree. Project revision drift pauses recovery.
Project source artifacts can be repaired without repeating project creation/patch.

`approval-proposals.ts` commits the pending proposal, review diff and receipt
together. Recovery reuses only a matching, still-pending, unexpired proposal.
Approval application has a separate atomic claim: it locks the waiting run before
the approval row, requires the worker to release its lease, and admits only one
request. `execution_uncertain` remains true from claim until a definitive result
is stored. A backend error/timeout/cancellation pauses the owning run and blocks
generic resume. An orphaned approved row also blocks resume. A transport failure
is never evidence that an external command or patch did not happen.

`coding/approval-results.ts` saves the full encrypted definitive result, approved
argument signature, applied file contents and diff in `coding_approval_results`.
Its commit also changes the approval's terminal status and clears uncertainty.
Publication is a separate idempotent transaction: it creates source artifacts,
the applied diff, summary message, output links, activity events, updated encrypted
checkpoint and continuation handoff, then marks the result finalized. All writes
use the same transaction. A publication failure rolls everything back while
preserving definitive execution proof. Neither publication nor its recovery calls
workspace methods or reexecutes a command. A mismatched proof pauses the run;
generic resume cannot skip unpublished approval results.

The worker periodically recovers definitive unpublished results. The authorized
conversation approval endpoint also repairs publication after restart. Persistent
handoffs become queued in the publication transaction. Inline handoffs become a
durable `approval_ready` checkpoint, then claim a versioned expiring lease and
heartbeat while continuing. A replacement process can release an expired inline
approval lease and recover its saved decision; the previous owner is fenced out.
An approval whose external result is still unknown remains blocked, not finalized.

Completed decisions retain output revision IDs and workspace IDs in checkpoints
and direct continuations. SDK recovery checks current access and reattaches the
saved workspace before any model request. Inaccessible context pauses recovery.
Recovery after a completed decision needs no pending tool to retain final output
links. These references are separate from input references and document edit bases.

| Injection / condition | Verified result | Evidence |
| --- | --- | --- |
| Lease lost before dispatch | Previous owner cannot invoke tool; replacement recovers stored decision | `smoke:sdk-recovery`, real temporary PostgreSQL |
| Artifact commit, result not saved | Receipt restores one revision and final output link | SDK HTTP `smoke:chat`, real PostgreSQL + scripted model |
| Project creation/patch commit, result lost | One project / one revision increment; derived artifacts repaired | `smoke:sdk-recovery`, local source storage |
| Project revision changes before recovery | Pause; original mutation is never dispatched again | `smoke:sdk-recovery` |
| Proposal and diff commit, result lost | One proposal/diff; existing approval ID reused | `smoke:sdk-recovery` |
| Proposal decided or expired | Pause rather than inventing a fresh approval | `smoke:sdk-recovery` |
| Workspace create succeeds remotely, response lost | Pause; one factory invocation, zero follow-up model calls | `smoke:sdk-recovery`, memory workspace fixture |
| Two approval requests; application effect then exception | One dispatch, explicit uncertain marker, paused run, generic resume rejected | `smoke:sdk-recovery`, application method injection |
| Completed ledger result + checkpoint, pending decision remains | Replay result without duplicate artifact or accounting | SDK HTTP `smoke:chat` |
| Decision completed + checkpoint, next model not requested | Checkpoint-only recovery preserves output link and exact token totals | SDK HTTP `smoke:chat` |
| Lease changes inside invocation before artifact commit | Artifact transaction rolls back; no unauthorized revision | `smoke:sdk-recovery` |
| Actual child process killed after artifact/receipt commit | Running ledger recovered by replacement owner; one revision, no tool redispatch, one final model request | `smoke:sdk-recovery` + `openai/crash-fixture.ts`, real PostgreSQL and OS process termination |
| Child killed after definitive approval result commit | Result proof survives, publication can be retried without approval execution | `smoke:sdk-recovery` + `openai/approval-crash-fixture.ts` |
| Database error after publication starts | Artifact/diff/message/checkpoint roll back together; concurrent recovery publishes one copy | `smoke:sdk-recovery`, real PostgreSQL trigger injection |
| Inline/persistent HTTP decision fails during publication | Authorized read/worker recovery completes the same run; one command execution, one summary and exit event | SDK `smoke:chat`, scripted workspace methods and model |
| Real HTTP server/worker child killed before publication | Fresh child publishes persisted proof and continues to final answer; external fixture effect count stays one | `smoke:sdk-recovery` + `openai/approval-server-fixture.ts`, loopback HTTP and real PostgreSQL |
| Inline approval continuation lease expires | Wrong tenant cannot repair; previous owner cannot save/dispatch; one replacement claim recovers pending decision | `smoke:sdk-recovery` |

Most cases are exception/boundary injections. Artifact and definitive approval
proof cases also kill real child processes at committed boundaries. The HTTP
restart case kills one child hosting both the actual server and persistent worker,
then starts a fresh child against the same temporary database. Model calls and
workspace methods remain scripted. It does not prove real Daytona crash recovery
or separate deployed server/worker restart behavior. Real Daytona baseline tests
do not prove this matrix.
Native SDK approval decision binding is being integrated under SDK-07 (workspace
path implemented; generic shell still pending). SDK-08 supplies native snapshot
capture/restore; SDK-09 supplies worker/event ownership fencing.
Do not treat this section as rollout approval.

### Durable standalone project migration (implementation; testing skipped)

SDK runs now use `coding/project-migration-state.ts` and migration 022 rather than
the legacy in-memory migration closure. `agent_project_migrations` binds one
encrypted draft to the run, tenant, project, confirmed proposal and base revision.
It stores original/seed/current files and the failed-patch flag. Existing file
limits, stack validation, confirmation expiry and revision checks still apply.

Each staged `apply_patch` reads the current durable draft, checks the owning SDK
operation, increments its draft version, and saves both the files and a
`project-migration-stage` receipt in one transaction. A lost tool result can be
reconstructed only for that exact stored version. Replaying a completed result
keeps the draft dispatcher rather than switching to normal project mutation tools.

Before project mutation, the definitive final model result is saved separately.
Recovery can reuse that prepared result without another model request. Commit
locks the conversation/run/project in a consistent order, rejects pending or
uncertain tools, and atomically updates project revision, source pointer, derived
artifacts/diff and committed migration proof. Repeated commit observes the stored
revision; drift pauses recovery. R2 object upload itself is outside PostgreSQL
atomicity: a rolled-back upload may leave an unreferenced object, while the project
source pointer/revision remain unchanged. This is not an exactly-once R2 claim.

Final message creation, output links, run status and migration message identity
share another transaction. A retry can use the existing message identity rather
than create a duplicate response. The same owner check now fences SDK final
message/status publication generally. Fresh inline SDK runs create checkpoint 1
together with their run row, before the first tool can execute. Resume locks the
conversation before the run, matching publication/branch lock order.

An instruction on an uncommitted migration clears the prepared final result so the
model can revise the draft. An instruction on an already committed migration is
rejected for that resume: resume without an instruction publishes the saved result;
new work must use a new chat turn. SDK worker recovery errors persist as paused.
The legacy migration implementation retains its existing dispatch path.

No tests, smoke scripts or typecheck were run for these changes, as requested.

### Approval execution ownership (implementation; testing skipped)

Migration 023 adds owner, version, expiry and durable stop-request fields to
coding approvals. A successful claim binds the execution to the exact tenant,
conversation, agent, run, workspace, arguments and reviewed base version. It uses
the current configured lease duration with a five-second minimum. A heartbeat
renews the same unexpired owner/version while its parent run is waiting. Dispatch
checks current ownership first. An expired lease cannot be renewed late.

`coding/approval-execution.ts` marks expired/missing execution leases as uncertain,
preserves the approval's arguments and workspace, fences the old execution and
pauses its parent run. It never calls a workspace method. The persistent worker
performs this maintenance even when all execution slots are occupied; authorized
approval reads also repair expired executions. Legacy approved rows without an
owner receive a 60-second grace period when migration 023 is applied.

Only the matching unexpired execution may store a definitive result. Ambiguous
or malformed results cannot be certified as completed. Definitive result proof
and terminal approval status still commit together. A known no-effect patch
conflict updates its pending review/diff only while its owner remains valid.
Approval log publication also checks owner/version/expiry/stop state in SQL.

Stop requests persist before the local controller is aborted. A different server
process observes the stop through its heartbeat, so stopping does not depend on
the request reaching the process that owns the in-memory controller. If a result
is already known when Stop arrives, it may still be recorded as fact, but the run
does not automatically resume afterward. Remote effects already in flight may
still finish; uncertain executions require evidence-based operator reconciliation.
There is no exactly-once claim or automatic retry for those external operations.

Testing, smoke execution, typecheck and database migration were skipped for these
changes. Existing isolated fixture setup was adjusted to include the new lease
metadata, without running it. SDK-11 implementation is ready for owner review in
PR/Waiting Approval; that state is not runtime verification or rollout approval.
General initial inline-run restart handling and remaining event fencing continue
under the already In Progress SDK-09. No new To Do card was started.

### Recovery runbook

1. Keep the run paused while inspecting its scoped decision, operation key, ledger
   status and encrypted receipt through authorized server-side tooling. Correlate
   organization, user, conversation, run and workspace; never expose credentials
   or decrypted user content in operational logs or Trello comments.
2. Resume the same run through `/api/coding-runs/:id/resume` only when eligible.
   Its pending decision is processed before a new model call. A matching receipt
   permits reconstruction; a missing/mismatched proof pauses again. Resume does
   not authorize resetting an uncertain ledger entry or creating a new tool call.
3. For changed project revisions, inspect the current source and recorded revision.
   Preserve both versions for review. Do not decrement the project revision or
   overwrite a newer revision to make an old receipt match.
4. For an unknown workspace/command/push effect, inspect that exact sandbox, file
   diff, command logs or remote commit through existing authorized tools. A missing
   response does not prove failure. Stop further execution if evidence is incomplete.
5. For `approved` or `execution_uncertain` approvals, generic resume is blocked.
   Inspect the exact approved arguments, base revision, workspace and external
   result. Do not reset the approval to pending or repeat the command. There is
   currently no operator adjudication endpoint for unknown external effects.
   Definitive results with pending publication are instead repaired from their
   encrypted proof by the worker or authorized approval endpoint. Native SDK
   approval decision binding is covered by the SDK-07 workspace bridge below;
   generic shell integration remains open.
6. Preserve migrations 018-024 and encrypted state during runtime rollback. Set
   new-run default to legacy if required; existing SDK runs retain their recorded
   runtime. Do not route their pending operations through the legacy dispatcher.

`bun run smoke:sdk-model` reads the latest configured agent credential per provider
from the existing local application database (optionally restrict with
`AGENT_SDK_SMOKE_AGENT_ID`). It sends only a fixed test prompt and a harmless
ping tool, writes no application rows, and prints no credentials, endpoints or
response contents. It makes billable real model requests with a 45-second timeout.
`not_configured` is an unverified provider, not a passing real-provider test:
the command exits 2 for missing configuration and 1 for a failed provider check.

## Worker and inline lifecycle (SDK-09; implementation, testing skipped)

Migration 024 adds `coding_runs.provider_retry_count`. The default provider retry
budget is five retries after the initial attempt (`AGENT_FAST_RETRY_LIMIT`); zero
disables automatic retries. Claims and process restarts preserve the budget.
Explicit user resume resets it. Retry status, counter increment and `run.retrying`
event commit together under the conversation lock. Base/max delay settings apply
to backoff, with jitter and a capped Retry-After. Exhaustion saves a failed run
with `provider_retry_exhausted`; authentication/quota/refusal failures do not retry.
Uncertain operations and mismatched receipts remain paused for reconciliation.

New inline SDK runs insert their initial encrypted checkpoint and expiring,
versioned lease together. The engine heartbeats that lease; terminal publication
checks ownership before committing the message/run status. It releases ownership
after completion, pause or waiting. A transient failure schedules the same run,
without inserting a failed assistant response, and `/api/chat` returns HTTP 202
with `status: retrying`, `runId`, `conversationId` and `retryAt`. The existing UI
tracks that state alongside queued runs. Migration 024 gives pre-lease inline SDK
attempts a 60-second grace period and fences their previous version.

`handler.ts` is shared by the persistent worker and inline recovery/resume. It
checks current organization membership and agent ownership, loads scoped artifact
references, and asks the engine to rebuild current credentials, tools and context.
Stored runtime/model identity stays attached to the run/checkpoint. A missing
current checkpoint or mismatched runtime pauses instead of rebuilding a fresh
task. Empty initial history is hydrated from the current active conversation;
nonempty recovery history retains the previous work. The handler forwards the
complete checkpoint into SDK-08 native-state capture/restore. SDK-07 now binds
workspace approval decisions; generic shell integration remains open.

`inline.ts` constructs a recovery worker without starting it on import. The server
entry point starts it when `import.meta.main` is true, independently of the
persistent-queue feature flag. It claims expired inline SDK attempts, due inline
retries and finalized approval handoffs, preserving the checkpoint, runtime and
retry budget. Explicit HTTP resume supplies a fresh versioned inline lease and
submits it to the same handler. SDK approval continuation does the same. Legacy
initial inline dispatch keeps its existing path; explicitly resumed legacy runs
with leases can also be recovered. Importing the app as a library does not start
background inline polling; an embedding application must start that worker itself.

Stop is durable for both `/api/chat/stop` and `/api/coding-runs/:id/stop`. The server
first writes `cancelled`, `user_stop`, stop time, lease invalidation/version bump,
cleared retry and cancellation events, then aborts local controllers. Approved
coding executions receive their durable stop request in the same transaction.
Remote calls already in flight may still finish; Stop forbids further guarded
dispatch/publication and does not claim to undo those effects. Terminal completion
cannot be replaced by a late callback from another version or resurrect a stopped
run. Model and tool dispatch recheck ownership; old workers cannot renew an
expired lease.

The `/stop` slash command uses the same durable cancellation path. Pending
approvals for the cancelled run are rejected in its Stop transaction, so they
cannot later dispatch or leave the conversation blocked awaiting a decision.
Conversation branch guards also recognize SDK and leased inline activity from
other processes. Initial enqueue/inline creation records the exact prompt ID for
recovery and version-aware transcript placement.

Queue events/telemetry, encrypted checkpoints and tool ledger writes validate run
scope, runtime, owner/version, status, stop and expiry. Live events also carry the
run owner. Diff rows and their events commit together under the conversation lock;
publication holds a run/approval row lock so Stop and replacement cannot race
between checking ownership and inserting output. Control-plane Stop/resume and
proven approval-result publication use their own scoped transactions.

The worker limits concurrent attempts, prevents overlapping polls, catches poll
errors and runs approval maintenance even when slots are full. Shutdown aborts
active controllers, revokes SDK leases before recovery and waits up to five
seconds for handler drain. Pending SDK tool decisions are still reconciled by
the operation ledger before new dispatch. Interrupted legacy worker attempts
pause for review. Poll, heartbeat, lease and retry-count configuration is clamped
to usable integer ranges; the heartbeat is below one third of the lease duration.

Maintenance also releases expired owners from already committed waiting/terminal
states without calling the model or tools. This repairs a process exit between
final publication and lease release, so approvals do not remain blocked by an
orphaned owner. A heartbeat that notices the waiting transition cannot prevent
the matching attempt from releasing its own committed handoff. Migration 024
also normalizes previously stopped, nonterminal rows to cancelled.

No tests, smoke runs, typecheck or database migrations were executed for this
implementation, per the owner's instruction. Migrations 022-024 remain unapplied;
apply the ordered migrations before running this source against an application
database. Only source review and formatting were performed. There is no current
runtime, crash-recovery or rollout validation for these changes. Native SDK
approval/clarification integration and its cross-task acceptance remain open.

The SDK-09 lifecycle implementation is ready for PR/Waiting Approval review.
This handoff covers the persisted-runtime/history checkpoint integration above;
it does not claim SDK-07 native interruption acceptance or validated rollout.
Review remains separate from those dependent delivery gates.

## Checkpoint schema and native state (SDK-08; implementation, testing skipped)

`checkpoint.ts` owns encrypted checkpoint encoding/decoding. Its data schema
allows only checkpoint metadata, objective/messages, structured summary,
provider/model/base URL identity, reasoning effort, round/progress, workspace,
project revision, artifact references, document bases, output revisions and SDK
Session items. Unknown root/model/message properties are dropped; application
agent, provider, credential and connection objects are not checkpoint fields.
Message content and JSON tool arguments remain user data, including literal
source code; this is not a promise to remove secrets a user puts in that content.
Validation errors contain no checkpoint payload or parser issues.

Queue enqueue/load/save/resume, PostgreSQL Session, round checkpoints and approval
handoffs use that same codec. A round locks the owning run, reads its current
checkpoint, merges defined updates and commits the next encrypted version with
its project-revision column. Summary, partial progress and existing references
survive when a round does not replace them. A new normalized history boundary
clears older native/session caches, preventing a second history append base.
Session compare-and-set preserves the other state fields and pauses on an owner
or version conflict. No mass conversion of stored legacy checkpoints occurs.

Runtime/schema compatibility:

| Stored state | Recovery behavior |
| --- | --- |
| Historical checkpoint without runtime metadata | Read as legacy regardless of the new-run default |
| Kataku schema 2, SDK history | Use normalized history and the pending-decision ledger; append Session history once |
| Kataku schema 2, native state from SDK 0.25.0 | Rebuild agent/tools/context, bind stored scope to the owning run, then restore with `contextStrategy: replace` |
| Different SDK version or unreadable native state, no pending decision or ambiguous tool result | Fall back to normalized history |
| Different SDK version/unreadable snapshot with pending work or ambiguous effects | Pause with `operation_uncertain`; no new provider/tool call |
| Unknown Kataku schema, wrong runtime, damaged encrypted payload | Pause with `operation_mismatch`; preserve stored checkpoint for review |
| Snapshot context belonging to another run/user/organization/agent/conversation | Pause; never use that native state or its history as a fallback |

`serializeSdkRunState()` uses the installed SDK's `toString` checkpoint format
with tracing-key transfer disabled, removes transferred traces and nested tool
input, and replaces application context with organization/user/agent/conversation/
run IDs only. Nested agent-tool resumptions are unsupported in this single-agent
phase and pause rather than bypassing that serialization policy. The pinned
dependency source defines the supported native schema; SDK version compatibility
is exact rather than assumed from semver. The complete snapshot stays encrypted
in server-side storage and is loaded through the owning checkpoint/lease, never
accepted from an HTTP client. Deserialization alone does not authenticate state.

The worker passes the complete checkpoint into the runtime. When the SDK returns
a supported interruption, the runtime saves its serialized RunState and normalized
history before handing back `waiting`, retaining the pending decision. Restoring
native state does not replay its already accepted model response or count it twice.
Native Session recovery seeds its fenced append base from the SDK's saved
boundary; history recovery uses normalized history. SDK round progress carries forward across
attempts, including replay of an already checkpointed decision.

An unresolved native interruption returns `waiting` before Runner dispatch. It is
not automatically approved, rejected or converted into a new model request.
SDK-07's workspace bridge below permits continuation only with published applied
result proof; generic shell integration remains open.
The adapter/storage work in SDK-08 is ready for PR/Waiting Approval review; native
application approval acceptance remains a dependent delivery gate.

References checked against the installed `@openai/agents-core` 0.25.0 source:
[Sessions](https://openai.github.io/openai-agents-js/guides/sessions/) and
[Human in the loop](https://openai.github.io/openai-agents-js/guides/human-in-the-loop/).
No tests, smoke runs, typecheck, model calls or database migrations were executed
for these changes, as instructed. Only source review and formatting were done;
historical passing tests do not validate the current codec/native recovery path.
Migrations 022-024 remain unapplied; no new migration is required for SDK-08.

## Native approval bridge (SDK-07)

The first SDK-07 integration covers dashboard workspace `apply_patch`, `git_push`
and `command_run` when the existing command policy requires approval. Standalone
project edits retain their existing policy. `needsApproval` uses the same JSON
schema validation and saved model decision as dispatch. It prepares the existing
Kataku proposal/diff under its stable ledger operation, then returns a native SDK
interruption before the effect runs. Repeated policy evaluation reads that same
proposal result rather than creating a second review request.

`ask_clarification` takes precedence over every other call in a model batch,
before the decision is persisted or any tool is dispatched. Otherwise a workspace
approval call is selected as the single call for that decision. Other calls in
that response are not scheduled or executed; the model can request subsequent
work after the user's decision. This does not depend on tool concurrency alone.
The existing clarification form remains `waiting_input`; its answer is a new user
message/checkpoint on the same run, with stale Session/native caches cleared.

Kataku's approval service still applies the reviewed workspace effect, including
base-revision validation, execution lease, current membership/agent ownership,
enabled coding tools, Stop and uncertainty handling. The exact approval result
is bound to the original operation through its transactional proposal receipt.
`bindApprovalResult()` replaces the cached proposal output with the definitive
result in the same transaction as artifact/message publication and the next
checkpoint. Native RunState and its committed Session boundary survive that
handoff. Rejected/expired operations retain terminal cancellation behavior and
are not sent to the workspace dispatcher.

On recovery, `resolveAppliedApproval()` checks the current run owner/version,
tenant/user/agent/conversation, pending decision/operation key, call name/arguments,
workspace, finalized proof and exact cached result. Only then may the runtime
mark the native interruption approved for continuation. The SDK invocation reads
the already completed ledger output; it does not call `runApproved` or repeat
the external operation. A missing, stopped, uncertain or mismatched proof pauses
instead of dispatching. A still-pending decision remains waiting.

Native interruption checkpoints now include the exact SDK Session append base.
Both native and history attempts use a version-fenced per-attempt Session store;
native attempts seed it from the saved SDK boundary, history attempts from the
selected normalized history. This keeps a normalized tool-round checkpoint from
changing the SDK's append base before its own final Session write. A native
checkpoint without an explicit Session boundary pauses for review rather than
guessing whether pending call items were already appended.

```mermaid
stateDiagram-v2
  Running --> WaitingInput: clarification selected before other calls
  WaitingInput --> Running: append user answer and claim same run
  Running --> WaitingApproval: prepare proposal and save native interruption
  WaitingApproval --> Applying: scoped user approval and execution lease
  Applying --> Ready: save definitive result and publish proof atomically
  Ready --> Running: native approval consumes cached result
  WaitingApproval --> Cancelled: reject, expiry or Stop
  Applying --> Paused: interrupted or ambiguous external effect
  Running --> Paused: missing or mismatched recovery proof
```

The generic dashboard `run_shell_command` now uses the same native bridge for SDK
runs. Preparation validates the read-only command policy and records the reviewed
command, server working directory, exact arguments, run/call IDs and proposal
receipt without starting a process. Historical unbound shell approvals keep their
existing path. Managed shell and coding approvals share claim, owner/version,
heartbeat, durable Stop, definitive proof publication and expiry recovery. Shell
execution revalidates the command and working directory and checks current
membership and agent ownership. Coding-tool permission is required for workspace
operations; generic shell retains its separate read-only policy.

Managed shell execution is asynchronous, with bounded captured stdout/stderr and
a 15-second timeout, so lease heartbeats and cancellation can run concurrently.
The helper never retries the process. Cancellation, timeout and transport failure
are treated as uncertain and require review; a known nonzero exit is a definitive
failed result. Terminating the parent shell is not a guarantee that every child
process or remote effect has stopped. The completed structured shell result maps
to `done` on SDK resume, rather than incorrectly creating a second approval wait.
Only historical plain-text shell proposals use the legacy waiting classification.

Review expiry now uses a scoped transaction with conversation/run locks, database
time and a pending-only update. It cannot change an approval already claimed for
execution. Once no approval remains pending/approved, an expired review cancels
the waiting parent run, fences its lease and records cancellation events. Worker
maintenance performs the same expiry recovery without waiting for a browser read.

SDK-07 remains In Progress pending the final lifecycle/source audit. No new tests,
smoke runs, typecheck, model calls or migrations were executed; source reads and
formatting only. These changes are local and uncommitted, with no PR or deployment.
The Trello connector is unavailable in the current tool session; the pending
progress comment is recorded below for synchronization when access returns.

### SDK-07 review handoff

Generic shell approval integration is implemented locally: `approval-scope.ts`
limits the shared service to coding approvals and run-bound SDK shell approvals;
`approval-proposals.ts` stores operation-bound shell proposals; `shell-tool.ts`
adds cancellable asynchronous execution; `approval.ts`, `approval-execution.ts`,
`approval-results.ts`, `live.ts` and `queue.ts` apply the shared lease, Stop and
publication fences. `approval-expiry.ts` provides atomic pending-only review
expiry through the worker and authorized endpoints. `openai/events.ts` now
distinguishes completed JSON shell output from historical proposal text so a
completed operation does not pause for approval again. Structured `ok: true`
also overrides the historical prose-only built-in failure classifier. Shell
proposal reconciliation now binds the recorded command and working directory
as well as the tool arguments/workspace before recovering a lost response.
Approval claims match the reviewed tool call and the agent owning the run.
Execution checks and lease renewals also require that same agent. Maintenance
revisits waiting runs whose review expired before the run entered waiting.
A saved clarification decision with a checkpointed answer is completed under
the operation ledger guard so replay can retain the user's answer.
Testing, smoke, typecheck
and migrations remain skipped by user instruction; no runtime success is claimed.
Migrations 022–024 remain unapplied. The source review traced the dashboard
decision route, approval claim, execution guard, result publication, SDK resume,
and existing QuestionForm lookup. The shell approval detail retains stdout and
stderr for the dashboard after refresh. SDK-07 is ready for implementation review.
The card moved to PR/Waiting Approval on 30 December 2026.
The [review comment](https://trello.com/c/pH2436zk#comment-6b34f74a444fc2d809597519) records the implementation scope and skipped testing.

## SDK-05 progress and text continuation

SDK-05 is ready for implementation review. Source review covered the null turn
limit for Plan/Agent in the installed SDK 0.25.0, tool concurrency 1, disabled
default tracing, cancellation propagation, mode restrictions, artifact and
revision references, and the existing preview handoff after project completion.
The 25/50/100-round simulations, crash exercises, browser checks and typecheck
were skipped by owner instruction. This handoff provides source evidence only.

After the SDK stream completes, the runtime validates a nonempty final answer
and zero pending tools. It checkpoints that answer and its assistant history entry
before completing the model decision. A recovered attempt verifies this final
marker against history and any pending decision, then returns the saved answer
for transactional publication. A new user instruction removes the marker.
Checkpoint mismatch pauses the run for review.

SDK tool definitions include tools that can become available during the run.
The engine supplies a current availability predicate to the SDK isEnabled hook
and checks it again before approval preparation and execution. After start_project
or project recovery, the standalone project's file tools are available and the
repository tools are removed from model selection. Plan exposes workspace reads
when the workspace becomes available, subject to its read policy. The existing
Kataku dispatcher continues to validate scope and arguments.

For models with a known context window, the adapter estimates request tokens
including tool schemas and reserves capacity for output and a safety margin.
At the compaction threshold it shortens older bulky tool results for the provider
request. System and user instructions, assistant decisions, call IDs/arguments,
and the two newest tool batches remain intact. Full outputs remain in durable
history. A request that still exceeds the budget pauses for review. Models with
unknown capacity retain their existing request behavior. This is the initial
context reduction stage. If the projected history still reaches the compaction
threshold, a tools-free provider request summarizes older activity into validated
fields for objective, instructions, decisions, completed and pending tasks,
important files, unresolved errors, test results and next actions. Exact system
and user messages and the two newest tool batches accompany the summary.
The request uses the selected provider/model and cancellation signal. Its usage
is added to the accepted model response. Saved decision replay skips summarization.
Summaries affect request context only and can be rebuilt from durable history.
A summary that is malformed, truncated, or still too large stops continuation.

The SDK progress tracker rebuilds completed batches from the current user turn.
Repeated calls with unchanged outputs receive a recovery prompt before another
identical batch is stopped. Plan research without new source URLs switches to a
tools-free request for an explicitly partial answer.

The model adapter continues text-only responses that end with finish_reason=length
up to three times. It merges overlapping text using the existing continuation
helper, keeps the initial streamed prefix, and emits the remaining suffix once.
The accepted response includes usage totals for all continuation requests, with
estimated usage marked accordingly. Truncated tool calls, empty truncated output,
and exhausted continuation attempts stop before tool dispatch. The accepted
response and operation decision are persisted through the existing runtime path.
Provider failure during continuation may require a fresh attempt because partial
provider responses are held in memory until the complete response is accepted.
Testing and model requests were skipped by user instruction.

## SDK-04 dashboard event mapping

The engine creates a leased run for ordinary dashboard conversations when the SDK runtime is selected. The following events share an ordered publication queue within each attempt.

| Runtime callback | Dashboard event | Replay behavior |
| --- | --- | --- |
| Model wait | `model.waiting` | Starts the draft for the next response. |
| SDK text and reasoning deltas | `answer.delta`, `reasoning.delta` | The client appends each database sequence once. |
| Tool start and result | `tool.started`, `tool.completed` | The same tool call ID links its arguments, result and approval status. |
| Usage and completed reasoning | `activity` | The run view merges live events and the saved run snapshot. |

The dashboard reconnects with its last sequence and starts from zero after refresh. Polling and streaming both use the selected organization. After stream completion the engine drains pending activity writes before publishing the final message. Testing was skipped by request.

Telegram SDK checkpoints retain the originating channel, pairing and chat IDs. Worker recovery reloads the current pairing role and verifies its user, organization and agent. Migration 025 adds a pending delivery row per published assistant message in the same transaction for Telegram prompts. The webhook and worker claim the same row before sending. A revoked pairing suppresses delivery. If the process dies after claiming, or Telegram may already have accepted part of a reply, the row stays sending or uncertain for manual review. Historical checkpoints without a chat ID cannot deliver a recovered reply. Migration 025 was written and has not been applied.

An existing specialist delegation uses the selected SDK Runner with the child's own provider settings, a two-round tool budget and the parent cancellation signal. Its tools and step reports retain the child call IDs; the child cannot delegate recursively.

## Planning dates

### SDK-13 source hardening notes

The regression audit added source-level safeguards in four boundaries:

- Provider retry classification keeps credentials/policy/quota terminal, while
  429 and transient 5xx/network failures remain worker-owned retries. Stop and
  lease fences prevent a cancelled or replaced attempt from being rescheduled.
- Checkpoint and approval recovery reads/writes repeat organization, user and
  conversation predicates, validate runtime/schema/context identity, and pause
  on ambiguous effects. Branch/retry message IDs are verified against their
  conversation before active-leaf mutation.
- Final publication rejects empty completed answers or pending tools. Native SDK
  final answers are checkpointed before the completed event is emitted.
- CodingLive and its backend stream use tenant-scoped sequence cursors, reject
  malformed event IDs, and stop on 401/403 during either SSE or polling fallback.
- The provider parser fails closed on malformed content, tool-call shape, and
  SSE JSON. Project migration locks, decision checks, and project publication
  repeat organization/user predicates instead of relying only on run or project
  IDs.

These are source findings and hardening changes, not runtime acceptance evidence;
the owner instruction still skips tests, smoke runs, provider calls, migrations
and browser verification.

### SDK-12 Daytona evaluation

The SDK-12 source review is documented in docs/daytona-sdk12-poc.md. Kataku
retains the installed @daytona/sdk adapter for this migration. The report
separates implemented Daytona behavior, official sandbox-client capabilities,
and unverified runtime parity. No @daytonaio/sdk package is pinned locally.
The requested real-service PoC and smoke run were skipped under the owner's
testing instruction, so the report makes no live Daytona claim.

### SDK-13 regression audit

The source acceptance matrix is documented in docs/sdk13-regression-matrix.md.
It separates source review, scripted provider, real provider, real database,
real Daytona and browser evidence. The owner instructed this migration to skip
all tests, smoke runs, browser checks, model requests and migrations, so SDK-13
cannot claim runtime acceptance or promotion from the current evidence.

All 15 task cards and the epic have Trello due dates. The conservative plan uses
208 hours / 26 workdays, one engineer, Monday-Friday 09:00-17:00 UTC+7, starting
30 December 2026. Weekends and 1 January 2027 are nonworking; other holidays and
leave are not modeled. Epic target: 4 February 2027 17:00 UTC+7. Individual start
and due times are documented on each card. These are planning estimates;
SDK-15 remains gated on stabilization/recovery/rollback evidence.

Workflow updated by the owner: finish existing In Progress cards before taking
new To Do cards. Completed work moves to PR/Waiting Approval. Cards already in
Done stay there. The owner subsequently instructed us to skip testing and record
that fact on the task comments. No further tests, smoke runs or typecheck commands
are to be started under that instruction. Results above are historical evidence
from before that workflow change, not acceptance of subsequent edits.
SDK-11 implementation is ready for PR/Waiting Approval after source review.
Testing remains skipped, and historical passing cases do not validate the latest
draft/commit or approval execution lease changes. Other In Progress tasks remain
active; neither SDK-11 review readiness nor this document completes the migration.
