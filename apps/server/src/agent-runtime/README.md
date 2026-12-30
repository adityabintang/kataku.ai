# Kataku agent runtime operations

OpenAI Agents SDK is the default for new conversation, Plan and Agent runs.
config.ts and registry.ts select SDK even when AGENT_RUNTIME is unset or blank.
The local server was restarted and a nonpilot HTTP request completed through
the persistent worker with SDK. No production deployment is implied.

Existing runs use coding_runs.runtime. Historical checkpoints without runtime
metadata remain legacy. Legacy code remains for recovery and explicit rollback;
changing the default never converts existing runs or checkpoints.

## Architecture and ownership

| Component | Responsibility |
| --- | --- |
| engine.ts | Rebuild identity, credentials, model, permissions, mode and tools; publish messages/artifacts |
| registry.ts / openai/runtime.ts | Runtime selection; SDK owns model/tool iteration |
| openai/model.ts | Adapt existing openai/custom providers, streaming, context and usage |
| openai/tools.ts | Preserve schemas and invoke the scoped Kataku dispatcher |
| queue.ts / worker.ts / handler.ts | PostgreSQL leases, retry, cancellation and rebuilding context |
| postgres-decisions.ts | Persist accepted model decisions before tool dispatch |
| decisions.ts / operation-context.ts | Operation keys, argument/result matching and uncertain effects |
| openai/session.ts / checkpoint.ts | Versioned history/checkpoints fenced by current ownership |
| coding/approval-*.ts | Consent, execution lease, result publication and review expiry |
| coding/daytona-sandbox.ts | Existing Daytona lifecycle/workspace adapter |

SDK is pinned to @openai/agents 0.25.0. It does not replace Kataku's PostgreSQL
workers, tool authorization, encrypted credentials or Daytona adapter. Each run
uses a fresh Runner. SDK retries are disabled so Kataku owns the retry budget.
Tools execute sequentially. Tracing is disabled by default; sensitive trace
payloads are disabled.

Before dispatch, decisions and operations are stored with tenant/user/run
ownership. Operation identity includes persisted step and tool position;
provider call IDs alone do not authorize redispatch. Completed results are
reused only after operation/name/argument checks. Receipts reconcile supported
database effects. Unknown external command/workspace/push outcomes remain paused.
This does not guarantee exactly-once execution of arbitrary external effects.

## Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| AGENT_RUNTIME | openai-agents | New-run default; legacy is explicit rollback |
| AGENT_SDK_PILOT_ORG_IDS | empty | Orgs forced to SDK for new runs, including during a legacy rollback |
| AGENT_PERSISTENT_ENABLED | false | Persistent Plan/Agent dispatch; requires a separate worker |
| AGENT_SDK_TRACING_ENABLED | false | Keep disabled unless explicitly configured |
| AGENT_SDK_TOOL_CONCURRENCY | 1 | Only 1 is supported during migration |
| AGENT_WORKER_CONCURRENCY | 3 | Concurrent worker attempts |
| AGENT_LEASE_MS | 60000 | Lease duration, minimum 5000 ms |
| AGENT_HEARTBEAT_MS | 10000 | Clamped to at most one third of the lease |
| AGENT_WORKER_POLL_MS | 1000 | Poll interval, minimum 100 ms |
| AGENT_FAST_RETRY_LIMIT | 5 | Retries after the initial attempt |
| AGENT_RETRY_BASE_MS / AGENT_RETRY_MAX_MS | 2000 / 900000 | Backoff bounds |

Context/progress/stall options are in config.ts. Existing provider credentials
and endpoints remain in application configuration. Never put keys in commands,
logs or Trello. From repository root, use separate terminals for server/worker:

```powershell
bun run --cwd apps/server dev
bun run --cwd apps/server start:agent-worker
```

The worker requires AGENT_PERSISTENT_ENABLED=true. After environment changes,
restart the full Bun watcher: source reload can retain inherited old values.
Production services must use their own configured supervisor/environment.

## Observe and recover

```powershell
bun run --cwd apps/server worker:status
bun run --cwd apps/server src/agent-runtime/metrics-status.ts 24
bun run --cwd apps/server src/agent-runtime/migration-preflight.ts
bun run --cwd apps/server src/agent-runtime/stabilization-status.ts
```

These operator commands read state. worker:status reports runs, not whether idle
workers exist. Metrics include runtime/status, recorded provider/model/phase
requests, usage, retries/recoveries, expired leases and uncertain approvals.
Checkpoint failures emit sanitized agent.checkpoint.failed logs; no dedicated
persisted counter exists. Missing/estimated usage is not verified billing.
Reports use the operator DB role and are not tenant HTTP APIs.

For a paused or ambiguous run:

1. Keep it paused while matching org/user/conversation/run/decision/operation and
   workspace. Inspect content only with authorized server-side tooling.
2. Resume the same run through /api/coding-runs/:id/resume only when eligible.
   Saved decisions/results are processed before another model request.
3. Inspect exact effects and versions. Missing responses do not prove failure.
   Do not reset uncertain ledger entries, decrement revisions or issue a new
   command to bypass reconciliation.
4. Approved/uncertain approvals block generic resume. The worker/approval service
   repairs definitive results awaiting publication from encrypted proof. Unknown
   external effects have no operator adjudication API.
5. Stop through existing chat/run controls and check persisted cancelled status.
   Losing ownership must not publish a late answer.

## Rollback and cleanup

For new-run rollback set AGENT_RUNTIME=legacy **and clear
AGENT_SDK_PILOT_ORG_IDS**, then restart the full server. Keep SDK-capable workers
for already persisted SDK runs. Preserve migrations 018-025 and encrypted
checkpoints/receipts. Do not downgrade schema or rewrite runtime identity.
Recovery smoke verifies runtime-pinned continuation and rollback selection with
real disposable PostgreSQL/server/worker processes.

stabilization-status distinguishes legacy drain from permission to remove legacy.
An empty process queue is insufficient: waiting/input/retry/paused legacy runs
also matter. The command conservatively keeps removal closed pending documented
acceptance/rollback review. Legacy removal would remove the current in-process
rollback option, so its replacement must be explicit before deletion.

## Verification and evidence

```powershell
bun run --cwd apps/server typecheck
bun run --cwd apps/server test
bun run --cwd apps/server smoke:sdk-recovery
bun run --cwd apps/server smoke:chat
bun run --cwd apps/server smoke:artifacts
bun run --cwd apps/web build
bun run --cwd apps/server smoke:browser openai-agents --approval
```

Database smokes create/drop temporary local databases. Browser smoke uses a
disposable Edge/Chromium profile and scripted provider. --approval uses a memory
workspace and covers consent/rejection/expiry; separate --daytona opts into real
sandbox/preview access. Live model/workspace commands incur real service calls.
Keep their evidence separate from scripted results.

Current evidence: 207 server tests/682 assertions, typecheck and full recovery/
rollback smoke pass; SDK default is verified locally through HTTP/worker. Edge
artifact/streaming/mobile/clarification/Stop/reconnect/consent/rejection/expiry and
real Daytona workspace/preview have separate acceptance evidence. Live custom
provider conversation/Plan/Agent and document revision workflows passed.

See [ACCEPTANCE.md](ACCEPTANCE.md) for evidence/limits,
[PILOT-HANDOFF.md](PILOT-HANDOFF.md) for rollout/benchmark history and
[MIGRATION-HISTORY.md](MIGRATION-HISTORY.md) for archived implementation detail.
The first five-pair Plan benchmark was +19.2%; the separately preserved profiled
batch was -10.17%. These small synthetic samples establish neither a stable
regression nor a speedup. Monitor actual workloads without removing durability
guards to chase latency.

Plan: docs/agent-sdk-migration.md. [Trello epic](https://trello.com/c/ipHN4Zex),
[stabilization task](https://trello.com/c/BMiT5CRz). docs/ is currently Git-ignored;
runbook/evidence beside the implementation remain reviewable with the code.
Changes remain local/uncommitted. No legacy removal or production deployment is
claimed.
