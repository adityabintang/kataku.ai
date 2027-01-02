import { type ChatMode, linkMessageArtifacts } from "../artifacts";
import { randomUUID } from "node:crypto";
import { setActiveLeaf } from "../branches";
import { decryptSecret, encryptSecret, sha256 } from "../crypto";
import { sql, withTenant } from "../db";
import type { RunEvent } from "@kataku/shared-types";
import type { AgentCheckpointState, LeasedRun, TokenUsage } from "./types";
import { agentRuntimeConfig, runtimeForOrganization } from "./config";
import { parseRuntimeName, type AgentRuntimeName } from "./runtime";
import { RunRecoveryPause } from "./decisions";
import { decodeCheckpoint, encodeCheckpoint } from "./checkpoint";
import { managedApproval } from "../coding/approval-scope";
import { pinnedPrompt } from "./quality/prompts";

export class ActiveRunConflictError extends Error {
  constructor(readonly runId: string) {
    super("Percakapan sudah memiliki run aktif.");
  }
}

export class RunCancelledError extends Error {
  constructor(readonly runId: string, readonly conversationId: string) {
    super("Run dibatalkan oleh pengguna.");
  }
}

export class RunRetryScheduledError extends Error {
  constructor(
    readonly runId: string,
    readonly conversationId: string,
    readonly retryAt: Date,
  ) {
    super("Run dijadwalkan ulang setelah gangguan sementara pada provider.");
  }
}

function mapLeasedRun(row: any): LeasedRun {
  return {
    id: row.id,
    runtime: parseRuntimeName(row.runtime ?? "legacy"),
    organizationId: row.organization_id,
    userId: row.user_id,
    agentId: row.agent_id,
    conversationId: row.conversation_id,
    leaseOwner: row.lease_owner,
    leaseVersion: Number(row.lease_version),
    checkpointVersion: Number(row.checkpoint_version),
    providerRetryCount: Number(row.provider_retry_count ?? 0),
    stopRequestedAt: row.stop_requested_at?.toISOString?.() ?? row.stop_requested_at ?? null,
  };
}

// Event ordering and ownership changes share the conversation lock. A row lock
// keeps Stop/claim from racing between the ownership check and the insert.
// postgres.js exposes a narrower TransactionSql inside begin(); keep this helper
// compatible with both the root client and its transaction callback.
async function lockActiveRun(tx: any, run: LeasedRun): Promise<boolean> {
  await tx`SELECT pg_advisory_xact_lock(hashtextextended(${run.conversationId},0))`;
  const [owned] = await tx`SELECT id FROM coding_runs WHERE id=${run.id}
    AND organization_id=${run.organizationId} AND user_id=${run.userId}
    AND agent_id=${run.agentId} AND conversation_id=${run.conversationId} AND runtime=${run.runtime}
    AND status='running' AND stop_requested_at IS NULL
    AND lease_owner=${run.leaseOwner} AND lease_version=${run.leaseVersion}
    AND lease_expires_at>clock_timestamp() FOR SHARE`;
  return Boolean(owned);
}

export async function enqueuePersistentRun(input: {
  organizationId: string;
  userId: string;
  agentId: string;
  conversationId: string;
  requestId: string;
  content: string;
  source: "dashboard" | "telegram";
  initialState?: AgentCheckpointState;
  runtime?: AgentRuntimeName;
  mode?: ChatMode;
  reasoningEffort?: string;
  /** Start a new version: move the active leaf here before appending (null starts a new root). */
  branchFrom?: string | null;
  /** Retry: answer this stored message instead of inserting a copy. */
  replyTo?: string;
}): Promise<{ runId: string; messageId: string; created: boolean }> {
  const runtime = parseRuntimeName(input.runtime ?? runtimeForOrganization(input.organizationId));
  return withTenant(input.organizationId, input.userId, async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${input.conversationId},0))`;
    const conversations = await tx<any[]>`
      SELECT id FROM conversations
      WHERE id=${input.conversationId}
        AND organization_id=${input.organizationId}
        AND user_id=${input.userId}
      FOR UPDATE`;
    if (!conversations[0]) throw new Error("Percakapan tidak ditemukan.");
    const existing = await tx<any[]>`
      SELECT id, organization_id, user_id, agent_id, conversation_id, runtime
      FROM coding_runs
      WHERE organization_id=${input.organizationId}
        AND user_id=${input.userId}
        AND request_id=${input.requestId}
      LIMIT 1`;
    if (existing[0]) {
      const message = await tx<any[]>`
        SELECT id FROM messages
        WHERE conversation_id=${input.conversationId} AND id=(
          SELECT (payload->>'messageId')::uuid
          FROM coding_run_events
          WHERE run_id=${existing[0].id} AND kind='queued'
          ORDER BY seq ASC LIMIT 1
        )`;
      return { runId: existing[0].id, messageId: message[0]?.id ?? "", created: false };
    }
    const active = await tx<any[]>`
      SELECT id FROM coding_runs
      WHERE conversation_id=${input.conversationId}
        AND status IN ('queued', 'running', 'retrying', 'waiting', 'waiting_input')
      LIMIT 1`;
    if (active[0]) throw new ActiveRunConflictError(active[0].id);

    if (input.branchFrom !== undefined) {
      if (input.branchFrom !== null) {
        const [branch] = await tx<any[]>`
          SELECT m.id FROM messages m
          JOIN conversations c ON c.id=m.conversation_id
          WHERE m.id=${input.branchFrom}
            AND m.conversation_id=${input.conversationId}
            AND c.organization_id=${input.organizationId}
            AND c.user_id=${input.userId}`;
        if (!branch) throw new Error("Branch message tidak ditemukan pada tenant ini.");
      }
      await setActiveLeaf(input.conversationId, input.branchFrom, tx);
    }
    let messages: { id: string }[];
    if (input.replyTo) {
      const [reply] = await tx<any[]>`
        SELECT m.id FROM messages m
        JOIN conversations c ON c.id=m.conversation_id
        WHERE m.id=${input.replyTo}
          AND m.conversation_id=${input.conversationId}
          AND c.organization_id=${input.organizationId}
          AND c.user_id=${input.userId}`;
      if (!reply) throw new Error("Pesan yang akan diulang tidak ditemukan pada tenant ini.");
      messages = [reply];
    } else {
      messages = await tx<any[]>`
          INSERT INTO messages (conversation_id, role, content, source, chat_mode, reasoning_effort)
          VALUES (${input.conversationId}, 'user', ${input.content}, ${input.source},
            ${input.mode ?? null}, ${input.reasoningEffort ?? null})
          RETURNING id`;
    }
    if (!input.replyTo) {
      await linkMessageArtifacts(
        tx,
        { orgId: input.organizationId, userId: input.userId },
        messages[0].id,
        "reference",
        input.initialState?.referenceRevisionIds ?? [],
      );
    }
    if (input.mode) {
      await tx`UPDATE conversations SET chat_mode=${input.mode}, updated_at=now()
        WHERE id=${input.conversationId} AND organization_id=${input.organizationId} AND user_id=${input.userId}`;
    }
    const runs = await tx<any[]>`
      INSERT INTO coding_runs (
        organization_id, agent_id, conversation_id, user_id, status, request_id,
        persistent, last_progress_at, runtime, prompt_message_id
      ) VALUES (
        ${input.organizationId}, ${input.agentId}, ${input.conversationId}, ${input.userId},
        'queued', ${input.requestId}, true, now(), ${runtime}, ${messages[0].id}
      )
      RETURNING id`;
    if (input.initialState) {
      await tx`
        UPDATE coding_runs SET checkpoint_version=1
        WHERE id=${runs[0].id} AND organization_id=${input.organizationId} AND user_id=${input.userId}`;
      await tx`
        INSERT INTO agent_checkpoints (
          organization_id, user_id, run_id, version, encrypted_state, project_revision
        ) VALUES (
          ${input.organizationId}, ${input.userId}, ${runs[0].id}, 1,
          ${encodeCheckpoint({ ...input.initialState, promptVersion:pinnedPrompt(input.initialState.promptVersion).version, schemaVersion: 2, runtime, resumeStrategy: input.initialState.resumeStrategy ?? "history" })},
          ${input.initialState.projectRevision ?? null}
        )`;
    }
    await tx`
      INSERT INTO coding_run_events (
        conversation_id, organization_id, user_id, run_id, kind, payload
      ) VALUES (
        ${input.conversationId}, ${input.organizationId}, ${input.userId}, ${runs[0].id},
        'queued', ${tx.json({ messageId: messages[0].id })}
      )`;
    return { runId: runs[0].id, messageId: messages[0].id, created: true };
  });
}

export async function claimReadyRun(workerId: string, leaseMs: number): Promise<LeasedRun | null> {
  const rows = await sql.begin(async (tx) => {
    const candidates = await tx<any[]>`
      SELECT id, organization_id, user_id, agent_id, conversation_id, runtime
      FROM coding_runs
      WHERE persistent = true
        AND stop_requested_at IS NULL
        AND (
          (status IN ('queued', 'retrying') AND (retry_at IS NULL OR retry_at <= now()))
          OR (status='running' AND lease_expires_at < now())
        )
      ORDER BY COALESCE(retry_at, created_at), created_at
      FOR UPDATE SKIP LOCKED
      LIMIT 1`;
    if (!candidates[0]) return [];
    return tx<any[]>`
      UPDATE coding_runs
      SET status='running',
          lease_owner=${workerId},
          lease_version=lease_version + 1,
          lease_expires_at=clock_timestamp()+${Math.max(1000, leaseMs)} * interval '1 millisecond',
          heartbeat_at=now(),
          retry_at=NULL,
          error=NULL, failure_code=NULL, completion_reason=NULL,
          updated_at=now()
      WHERE id=${candidates[0].id}
        AND organization_id=${candidates[0].organization_id}
        AND user_id=${candidates[0].user_id}
        AND agent_id=${candidates[0].agent_id}
        AND conversation_id=${candidates[0].conversation_id}
        AND runtime=${candidates[0].runtime}
      RETURNING id, runtime, organization_id, user_id, agent_id, conversation_id, lease_owner,
                lease_version, checkpoint_version, provider_retry_count, stop_requested_at`;
  });
  return rows[0] ? mapLeasedRun(rows[0]) : null;
}

export async function renewLease(run: LeasedRun, leaseMs: number): Promise<boolean> {
  const rows = await sql<any[]>`
    UPDATE coding_runs
    SET heartbeat_at=clock_timestamp(),
        lease_expires_at=clock_timestamp()+${Math.max(1000, leaseMs)} * interval '1 millisecond', updated_at=now()
    WHERE id=${run.id}
      AND organization_id=${run.organizationId} AND user_id=${run.userId}
      AND agent_id=${run.agentId} AND conversation_id=${run.conversationId} AND runtime=${run.runtime}
      AND status='running'
      AND lease_owner=${run.leaseOwner}
      AND lease_version=${run.leaseVersion}
      AND stop_requested_at IS NULL
      AND lease_expires_at>clock_timestamp()
    RETURNING id`;
  return rows.length === 1;
}

/** Inline SDK work remains recoverable even when persistent queue dispatch is disabled. */
export async function claimRecoverableInlineRun(
  workerId: string,
  leaseMs: number,
): Promise<LeasedRun | null> {
  return sql.begin(async (tx) => {
    const [candidate] =
      await tx`SELECT r.id,r.organization_id,r.user_id,r.agent_id,r.conversation_id,r.runtime FROM coding_runs r
      WHERE r.persistent=false AND r.stop_requested_at IS NULL
        AND (r.runtime='openai-agents' OR r.lease_owner LIKE 'inline-%' OR r.status='retrying')
        AND ((r.status='running' AND r.lease_expires_at<clock_timestamp())
          OR (r.status='retrying' AND (r.retry_at IS NULL OR r.retry_at<=clock_timestamp()))
          OR (r.status='paused' AND r.completion_reason='approval_ready'))
        AND NOT EXISTS(SELECT 1 FROM shell_approvals a
          LEFT JOIN coding_approval_results proof
            ON proof.approval_id=a.id AND proof.organization_id=r.organization_id AND proof.user_id=r.user_id
          WHERE a.run_id=r.id AND a.organization_id=r.organization_id AND a.user_id=r.user_id
            AND (a.status='approved' OR a.execution_uncertain
              OR (proof.approval_id IS NOT NULL AND proof.finalized_at IS NULL)))
      ORDER BY COALESCE(r.retry_at,r.updated_at),r.created_at
      FOR UPDATE OF r SKIP LOCKED LIMIT 1`;
    if (!candidate) return null;
    const [row] =
      await tx`UPDATE coding_runs SET status='running',lease_owner=${workerId},lease_version=lease_version+1,
      lease_expires_at=clock_timestamp()+${Math.max(1000, leaseMs)} * interval '1 millisecond',heartbeat_at=now(),
      retry_at=NULL,error=NULL,failure_code=NULL,completion_reason=NULL,completed_at=NULL,updated_at=now()
      WHERE id=${candidate.id} AND organization_id=${candidate.organization_id}
        AND user_id=${candidate.user_id} AND agent_id=${candidate.agent_id}
        AND conversation_id=${candidate.conversation_id} AND runtime=${candidate.runtime}
      RETURNING *`;
    return mapLeasedRun(row);
  });
}

/** Yield a claimed slot before dispatch, preserving the checkpoint and retry budget. */
export async function releaseRunLease(run: LeasedRun): Promise<boolean> {
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${run.conversationId},0))`;
    const [released] =
      await tx`UPDATE coding_runs SET status=CASE WHEN persistent THEN 'queued' ELSE 'retrying' END,
      lease_owner=NULL,lease_expires_at=NULL,lease_version=lease_version+1,retry_at=now(),updated_at=now()
      WHERE id=${run.id} AND organization_id=${run.organizationId} AND user_id=${run.userId}
        AND agent_id=${run.agentId} AND conversation_id=${run.conversationId} AND runtime=${run.runtime}
        AND status='running' AND stop_requested_at IS NULL
        AND lease_owner=${run.leaseOwner} AND lease_version=${run.leaseVersion}
        AND lease_expires_at>clock_timestamp() RETURNING id`;
    if (!released) return false;
    await tx`INSERT INTO coding_run_events(conversation_id,organization_id,user_id,run_id,kind,payload)
      VALUES(${run.conversationId},${run.organizationId},${run.userId},${run.id},'worker.released',${tx.json({ leaseVersion: run.leaseVersion })})`;
    return true;
  });
}

/** Recover a crash after publication without dispatching the completed work again. */
export async function releaseExpiredSettledLeases(): Promise<void> {
  const candidates = await sql`SELECT id,conversation_id,organization_id,user_id FROM coding_runs
    WHERE lease_owner IS NOT NULL AND lease_expires_at<clock_timestamp()
      AND status IN ('completed','failed','paused','waiting','waiting_input','cancelled')
    ORDER BY lease_expires_at LIMIT 100`;
  for (const candidate of candidates)
    await sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${candidate.conversation_id},0))`;
      const [run] = await tx`UPDATE coding_runs SET lease_owner=NULL,lease_expires_at=NULL,
      lease_version=lease_version+1,updated_at=now() WHERE id=${candidate.id}
        AND organization_id=${candidate.organization_id} AND user_id=${candidate.user_id}
        AND lease_owner IS NOT NULL AND lease_expires_at<clock_timestamp()
        AND status IN ('completed','failed','paused','waiting','waiting_input','cancelled')
      RETURNING id,conversation_id,organization_id,user_id`;
      if (run)
        await tx`INSERT INTO coding_run_events(conversation_id,organization_id,user_id,run_id,kind,payload)
      VALUES(${run.conversation_id},${run.organization_id},${run.user_id},${run.id},'worker.released',
        ${tx.json({ reason: "expired_after_publication" })})`;
    });
}

export async function loadLatestCheckpoint(run: LeasedRun): Promise<AgentCheckpointState | null> {
  const rows = await sql<any[]>`
    SELECT checkpoint.encrypted_state, run.checkpoint_version
    FROM coding_runs run
    LEFT JOIN agent_checkpoints checkpoint ON run.id=checkpoint.run_id
      AND checkpoint.version=run.checkpoint_version
      AND checkpoint.organization_id=run.organization_id AND checkpoint.user_id=run.user_id
    WHERE run.id=${run.id}
      AND run.organization_id=${run.organizationId} AND run.user_id=${run.userId}
      AND run.agent_id=${run.agentId} AND run.conversation_id=${run.conversationId} AND run.runtime=${run.runtime}
      AND run.status='running' AND run.stop_requested_at IS NULL
      AND run.lease_owner=${run.leaseOwner}
      AND run.lease_version=${run.leaseVersion}
      AND run.lease_expires_at>clock_timestamp()
    LIMIT 1`;
  if (!rows[0])
    throw new RunRecoveryPause(
      "lease_lost",
      "Run ownership was lost before loading its checkpoint.",
    );
  if (!rows[0].encrypted_state) {
    if (Number(rows[0].checkpoint_version) > 0) {
      throw new RunRecoveryPause(
        "operation_uncertain",
        "The current run checkpoint is missing; recovery requires review.",
      );
    }
    return null;
  }
  const state = decodeCheckpoint(rows[0].encrypted_state, run.runtime);
  if (parseRuntimeName(state.runtime ?? "legacy") !== run.runtime) {
    throw new RunRecoveryPause(
      "operation_mismatch",
      "Checkpoint runtime does not match its owning run.",
    );
  }
  return state;
}

export async function appendRunEvent(
  run: LeasedRun,
  kind: string,
  payload: Record<string, unknown> = {},
): Promise<boolean> {
  return sql.begin(async (tx) => {
    if (!(await lockActiveRun(tx, run))) return false;
    const rows = await tx<any[]>`
    INSERT INTO coding_run_events (
      conversation_id, organization_id, user_id, run_id, kind, payload
    )
    SELECT conversation_id, organization_id, user_id, id, ${kind}, ${tx.json(payload as any)}
    FROM coding_runs
    WHERE id=${run.id}
      AND organization_id=${run.organizationId} AND user_id=${run.userId}
      AND agent_id=${run.agentId} AND conversation_id=${run.conversationId}
      AND runtime=${run.runtime}
      AND lease_owner=${run.leaseOwner}
      AND lease_version=${run.leaseVersion}
      AND status='running' AND stop_requested_at IS NULL
      AND lease_expires_at>clock_timestamp()
    RETURNING seq`;
    return rows.length === 1;
  });
}

export async function recordModelRequest(input: {
  run: LeasedRun;
  round: number;
  requestKind: string;
  provider: string;
  model: string;
  finishReason?: string;
  usage?: TokenUsage;
  toolCount: number;
  responseLength?: number;
  durationMs?: number;
  errorCode?: string;
}): Promise<boolean> {
  return sql.begin(async (tx) => {
    if (!(await lockActiveRun(tx, input.run))) return false;
    const rows = await tx<any[]>`
    INSERT INTO agent_model_requests (
      organization_id, user_id, run_id, round, request_kind, provider, model,
      finish_reason, input_tokens, output_tokens, total_tokens, usage_source,
      tool_count, response_length, duration_ms, error_code
    )
    SELECT organization_id, user_id, id, ${input.round}, ${input.requestKind},
           ${input.provider}, ${input.model}, ${input.finishReason ?? null},
           ${input.usage?.inputTokens ?? null}, ${input.usage?.outputTokens ?? null},
           ${input.usage?.totalTokens ?? null}, ${input.usage?.source ?? null},
           ${input.toolCount}, ${input.responseLength ?? null}, ${input.durationMs ?? null},
           ${input.errorCode ?? null}
    FROM coding_runs
    WHERE id=${input.run.id}
      AND organization_id=${input.run.organizationId} AND user_id=${input.run.userId}
      AND agent_id=${input.run.agentId} AND conversation_id=${input.run.conversationId}
      AND runtime=${input.run.runtime}
      AND lease_owner=${input.run.leaseOwner}
      AND lease_version=${input.run.leaseVersion}
      AND status='running' AND stop_requested_at IS NULL
      AND lease_expires_at>clock_timestamp()
    RETURNING id`;
    return rows.length === 1;
  });
}

export async function saveCheckpoint(
  run: LeasedRun,
  state: AgentCheckpointState,
): Promise<number | null> {
  if (parseRuntimeName(state.runtime ?? "legacy") !== run.runtime) {
    throw new RunRecoveryPause(
      "operation_mismatch",
      "Cannot save a checkpoint for another runtime.",
    );
  }
  return sql.begin(async (tx) => {
    const rows = await tx<any[]>`
      UPDATE coding_runs
      SET checkpoint_version=checkpoint_version + 1,
          last_progress_at=now(),
          updated_at=now()
      WHERE id=${run.id}
        AND organization_id=${run.organizationId} AND user_id=${run.userId}
        AND agent_id=${run.agentId} AND conversation_id=${run.conversationId} AND runtime=${run.runtime}
        AND status='running'
        AND lease_owner=${run.leaseOwner}
        AND lease_version=${run.leaseVersion}
        AND stop_requested_at IS NULL
        AND lease_expires_at>clock_timestamp()
      RETURNING checkpoint_version, organization_id, user_id`;
    if (!rows[0]) return null;
    const version = Number(rows[0].checkpoint_version);
    await tx`
      INSERT INTO agent_checkpoints (
        organization_id, user_id, run_id, version, encrypted_state, project_revision
      ) VALUES (
        ${rows[0].organization_id}, ${rows[0].user_id}, ${run.id}, ${version},
        ${encodeCheckpoint(state)}, ${state.projectRevision ?? null}
      )`;
    return version;
  }).catch((error: unknown) => {
    // Never log the checkpoint, SQL parameters, provider body or credentials.
    const candidate = error && typeof error === "object" && "code" in error ? error.code : null;
    const code = typeof candidate === "string" && /^[A-Z0-9]{5}$/.test(candidate)
      ? candidate : "checkpoint_write_failed";
    console.error(JSON.stringify({ event: "agent.checkpoint.failed", phase: "checkpoint",
      runtime: run.runtime, runId: run.id, code }));
    throw error;
  });
}

export async function scheduleRetry(
  run: LeasedRun,
  retryAt: Date,
  failureCode: string,
  retryLimit = agentRuntimeConfig.fastRetryLimit,
): Promise<boolean> {
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${run.conversationId},0))`;
    const rows = await tx<any[]>`
    UPDATE coding_runs
    SET status='retrying', retry_at=${retryAt}, failure_code=${failureCode},
        provider_retry_count=provider_retry_count+1,
        error=NULL, completion_reason=NULL, completed_at=NULL,
        lease_owner=NULL, lease_expires_at=NULL, updated_at=now()
    WHERE id=${run.id}
      AND organization_id=${run.organizationId} AND user_id=${run.userId}
      AND agent_id=${run.agentId} AND conversation_id=${run.conversationId} AND runtime=${run.runtime}
      AND status='running'
      AND provider_retry_count<${Math.max(0, Math.floor(retryLimit))}
      AND lease_owner=${run.leaseOwner}
      AND lease_version=${run.leaseVersion}
      AND stop_requested_at IS NULL
      AND lease_expires_at>clock_timestamp()
    RETURNING id,provider_retry_count`;
    if (!rows[0]) return false;
    await tx`INSERT INTO coding_run_events(conversation_id,organization_id,user_id,run_id,kind,payload)
      VALUES(${run.conversationId},${run.organizationId},${run.userId},${run.id},'run.retrying',
        ${tx.json({ failureCode, retryAt: retryAt.toISOString(), attempt: Number(rows[0].provider_retry_count), retryLimit: Math.max(0, Math.floor(retryLimit)) })})`;
    return true;
  });
}

export async function finishRun(input: {
  run: LeasedRun;
  status: "completed" | "failed" | "paused" | "waiting" | "waiting_input" | "cancelled";
  reason: string;
  failureCode?: string;
  usage?: TokenUsage;
}): Promise<boolean> {
  const { run, usage } = input;
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${run.conversationId},0))`;
    const rows = await tx<any[]>`
      UPDATE coding_runs
      SET status=${input.status},
          completion_reason=${input.reason},
          failure_code=${input.failureCode ?? null},
          input_tokens=COALESCE(${usage?.inputTokens ?? null},input_tokens),
          output_tokens=COALESCE(${usage?.outputTokens ?? null},output_tokens),
          total_tokens=COALESCE(${usage?.totalTokens ?? null},total_tokens),
          usage_estimated=usage_estimated OR ${usage?.source === "estimated"},
          lease_owner=NULL,
          lease_expires_at=NULL,
          updated_at=now(),
          completed_at=${["completed", "failed", "cancelled"].includes(input.status) ? new Date() : null}
      WHERE id=${run.id}
        AND organization_id=${run.organizationId} AND user_id=${run.userId}
        AND agent_id=${run.agentId} AND conversation_id=${run.conversationId} AND runtime=${run.runtime}
        AND (status='running' OR status=${input.status})
        AND lease_owner=${run.leaseOwner}
        AND lease_version=${run.leaseVersion}
        AND lease_expires_at>clock_timestamp()
        AND (stop_requested_at IS NULL OR ${input.status}='cancelled')
      RETURNING conversation_id, organization_id, user_id`;
    if (!rows[0]) return false;
    await tx`
      INSERT INTO coding_run_events (
        conversation_id, organization_id, user_id, run_id, kind, payload
      ) VALUES (
        ${rows[0].conversation_id}, ${rows[0].organization_id}, ${rows[0].user_id},
        ${run.id}, ${`run.${input.status}`}, ${tx.json({ reason: input.reason })}
      )`;
    return true;
  });
}

// Shared by the history, detail and locked resume queries (outer table coding_runs).
export function supersededFailure() {
  return sql`(coding_runs.status='failed' AND coding_runs.assistant_message_id IS NULL
    AND EXISTS (SELECT 1 FROM coding_runs newer
      WHERE newer.conversation_id=coding_runs.conversation_id
        AND newer.organization_id=coding_runs.organization_id AND newer.user_id=coding_runs.user_id
        AND newer.prompt_message_id=coding_runs.prompt_message_id
        AND newer.created_at>coding_runs.created_at
        AND newer.status='completed' AND newer.assistant_message_id IS NOT NULL))`;
}

export function patchReviewRequired() {
  return sql`EXISTS (SELECT 1 FROM agent_tool_executions e
    WHERE e.run_id=coding_runs.id AND e.organization_id=coding_runs.organization_id
      AND e.user_id=coding_runs.user_id AND e.tool_name='apply_patch'
      AND e.status IN ('running','uncertain')
      AND (e.error_code='patch_conflict' OR (
        COALESCE(e.error_code,'') NOT LIKE 'patch_preview:%'
        AND NOT EXISTS (SELECT 1 FROM agent_operation_receipts r
          WHERE r.execution_id=e.id AND r.run_id=e.run_id AND r.organization_id=e.organization_id
            AND r.user_id=e.user_id))))`;
}

export async function resumeRun(input: {
  organizationId: string;
  userId: string;
  runId: string;
  instruction?: string;
  inlineLease?: { owner: string; milliseconds: number };
}) {
  const inlineLease = input.inlineLease ?? {
    owner: `inline-runtime-${randomUUID()}`,
    milliseconds: agentRuntimeConfig.leaseMs,
  };
  return withTenant(input.organizationId, input.userId, async (tx) => {
    const [target] = await tx`SELECT conversation_id FROM coding_runs WHERE id=${input.runId}
      AND organization_id=${input.organizationId} AND user_id=${input.userId}`;
    if (!target) return false;
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${target.conversation_id},0))`;
    const [conversation] = await tx`SELECT id FROM conversations WHERE id=${target.conversation_id}
      AND organization_id=${input.organizationId} AND user_id=${input.userId} FOR UPDATE`;
    if (!conversation) return false;
    const runs = await tx<any[]>`
      SELECT id, runtime, conversation_id, agent_id, checkpoint_version, persistent, status, events
      FROM coding_runs
      WHERE id=${input.runId}
        AND organization_id=${input.organizationId}
        AND user_id=${input.userId}
        AND conversation_id=${target.conversation_id}
        AND status IN ('failed', 'paused', 'waiting_input')
        AND checkpoint_version > 0
        AND NOT ${patchReviewRequired()}
        AND NOT ${supersededFailure()}
      FOR UPDATE`;
    const run = runs[0];
    const instruction = input.instruction?.trim();
    if (!run || (run.status === "waiting_input" && !instruction)) return false;
    const events = (run.events ?? []) as RunEvent[];
    const pendingClarificationIndex = events.findIndex(event =>
      event.type === "clarification" && event.clarification?.status === "pending");
    // An approval may still be running or have lost its response after an external effect.
    // A generic resume is not proof that applying it again is safe.
    const [unresolvedApproval] = await tx`SELECT id FROM shell_approvals
      WHERE run_id=${input.runId}
        AND organization_id=${input.organizationId} AND user_id=${input.userId}
        AND (status='approved' OR execution_uncertain=true) LIMIT 1`;
    if (unresolvedApproval) return false;
    const [unpublishedApproval] = await tx`SELECT r.approval_id FROM coding_approval_results r
      JOIN shell_approvals a ON a.id=r.approval_id
      WHERE a.run_id=${input.runId}
        AND a.organization_id=${input.organizationId} AND a.user_id=${input.userId}
        AND r.organization_id=${input.organizationId} AND r.user_id=${input.userId}
        AND r.finalized_at IS NULL LIMIT 1`;
    if (unpublishedApproval) return false;
    const [checkpoint] = await tx<any[]>`
      SELECT encrypted_state, project_revision FROM agent_checkpoints
      WHERE run_id=${input.runId} AND version=${run.checkpoint_version}
        AND organization_id=${input.organizationId} AND user_id=${input.userId}`;
    if (!checkpoint) return false;
    const state = decodeCheckpoint(checkpoint.encrypted_state, parseRuntimeName(run.runtime));
    if (parseRuntimeName(state.runtime ?? "legacy") !== parseRuntimeName(run.runtime)) {
      throw new Error("Checkpoint runtime does not match its owning run");
    }
    let message: { id: string } | undefined;
    let checkpointVersion = Number(run.checkpoint_version);
    if (instruction) {
      if (run.runtime === "openai-agents") {
        const [migration] = await tx`SELECT status,encrypted_state FROM agent_project_migrations
            WHERE run_id=${input.runId}
              AND organization_id=${input.organizationId} AND user_id=${input.userId}
            FOR UPDATE`;
        // A committed migration can publish its existing result; new work belongs in a new turn.
        if (migration?.status === "committed") return false;
        if (migration) {
          const draft = JSON.parse(decryptSecret(migration.encrypted_state));
          delete draft.finalResult;
          await tx`UPDATE agent_project_migrations
            SET encrypted_state=${encryptSecret(JSON.stringify(draft))},updated_at=now()
            WHERE run_id=${input.runId}
              AND organization_id=${input.organizationId} AND user_id=${input.userId}`;
        }
      }
      const messages = await tx<any[]>`
        INSERT INTO messages (conversation_id, role, content, source, chat_mode, reasoning_effort)
        VALUES (${run.conversation_id}, 'user', ${instruction}, 'dashboard', ${state.mode ?? null}, ${state.reasoningEffort ?? null})
        RETURNING *`;
      message = messages[0];
      state.messages.push({ role: "user", content: instruction });
      delete state.sdkSessionItems;
      delete state.serializedRunState;
      delete state.finalAnswer;
      state.resumeStrategy = "history";
      checkpointVersion++;
      await tx`
        INSERT INTO agent_checkpoints (
          organization_id, user_id, run_id, version, encrypted_state, project_revision
        ) VALUES (
          ${input.organizationId}, ${input.userId}, ${input.runId}, ${checkpointVersion},
          ${encodeCheckpoint(state)}, ${checkpoint.project_revision}
        )`;
    }
    if (instruction && pendingClarificationIndex >= 0) {
      const event = events[pendingClarificationIndex]!;
      events[pendingClarificationIndex] = {
        ...event,
        at: new Date().toISOString(),
        clarification: { ...event.clarification!, status: "answered" },
      };
    }
    // A clarification answer starts a new chat turn, even though the same run continues.
    const messageId = message?.id ?? null;
    const updated = await tx<any[]>`
      UPDATE coding_runs
      SET prompt_message_id=COALESCE(${messageId}::uuid, prompt_message_id),
          events=${tx.json(JSON.parse(JSON.stringify(events)))},
          assistant_message_id=CASE WHEN ${messageId}::uuid IS NULL THEN assistant_message_id ELSE NULL END,
          status=CASE WHEN persistent THEN 'queued' ELSE 'running' END, retry_at=NULL, failure_code=NULL, error=NULL,
          completion_reason=NULL, completed_at=NULL, stop_requested_at=NULL, provider_retry_count=0,
          checkpoint_version=${checkpointVersion},
          lease_owner=CASE WHEN persistent THEN NULL ELSE ${inlineLease.owner} END,
          lease_expires_at=CASE WHEN persistent THEN NULL ELSE clock_timestamp()+${Math.max(1000, inlineLease.milliseconds)} * interval '1 millisecond' END,
          lease_version=lease_version+1, updated_at=now()
      WHERE id=${input.runId}
        AND organization_id=${input.organizationId}
        AND user_id=${input.userId}
        AND agent_id=${run.agent_id}
        AND conversation_id=${run.conversation_id}
        AND runtime=${run.runtime}
      RETURNING id,lease_version`;
    await tx`
      INSERT INTO coding_run_events (
        conversation_id, organization_id, user_id, run_id, kind, payload
      ) VALUES (
        ${runs[0].conversation_id}, ${input.organizationId}, ${input.userId}, ${input.runId},
        'run.resumed', ${tx.json({ messageId })}
      )`;
    if (!updated.length) throw new Error("Run tidak dapat dilanjutkan.");
    return run.persistent
      ? { status: "queued" as const, message }
      : {
          status: "running" as const,
          message,
          state,
          agentId: run.agent_id,
          conversationId: run.conversation_id,
          lease: {
            id: input.runId,
            runtime: parseRuntimeName(run.runtime),
            organizationId: input.organizationId,
            userId: input.userId,
            agentId: run.agent_id as string,
            conversationId: run.conversation_id as string,
            leaseOwner: inlineLease.owner,
            leaseVersion: Number(updated[0].lease_version),
            checkpointVersion,
            providerRetryCount: 0,
            stopRequestedAt: null,
          } satisfies LeasedRun,
        };
  });
}

export async function skipClarification(input: {
  organizationId: string;
  userId: string;
  runId: string;
}): Promise<boolean> {
  return withTenant(input.organizationId, input.userId, async (tx) => {
    const runs = await tx<any[]>`
      SELECT id, conversation_id, events
      FROM coding_runs
      WHERE id=${input.runId}
        AND organization_id=${input.organizationId}
        AND user_id=${input.userId}
        AND status='waiting_input'
      FOR UPDATE`;
    if (!runs[0]) return false;
    const events = (runs[0].events ?? []) as RunEvent[];
    const index = events.findIndex(
      (event) => event.type === "clarification" && event.clarification?.status === "pending",
    );
    if (index < 0) return false;
    const event = events[index]!;
    events[index] = {
      ...event,
      at: new Date().toISOString(),
      clarification: { ...event.clarification!, status: "skipped" },
    };
    const stopped = await tx<any[]>`
      UPDATE coding_runs
      SET events=${tx.json(JSON.parse(JSON.stringify(events)))},
          status='cancelled',
          stop_requested_at=COALESCE(stop_requested_at, now()),
          completion_reason='Klarifikasi dilewati oleh pengguna.',
          completed_at=now(),
          lease_owner=NULL,
          lease_expires_at=NULL,
          updated_at=now()
      WHERE id=${input.runId}
        AND organization_id=${input.organizationId}
        AND user_id=${input.userId}
        AND status='waiting_input'
      RETURNING id`;
    if (!stopped[0]) return false;
    await tx`
      INSERT INTO coding_run_events (
        conversation_id, organization_id, user_id, run_id, kind, payload
      ) VALUES (
        ${runs[0].conversation_id}, ${input.organizationId}, ${input.userId}, ${input.runId},
        'run.cancelled', ${tx.json({ reason: "Klarifikasi dilewati oleh pengguna." })}
      )`;
    return true;
  });
}

export async function requestStop(
  organizationId: string,
  userId: string,
  runId: string,
): Promise<boolean> {
  return withTenant(organizationId, userId, async (tx) => {
    const [target] = await tx`SELECT conversation_id FROM coding_runs WHERE id=${runId}
      AND organization_id=${organizationId} AND user_id=${userId}`;
    if (!target) return false;
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${target.conversation_id},0))`;
    await tx`SELECT id FROM conversations WHERE id=${target.conversation_id}
      AND organization_id=${organizationId} AND user_id=${userId} FOR UPDATE`;
    const rows = await tx<any[]>`
      UPDATE coding_runs
      SET stop_requested_at=COALESCE(stop_requested_at, now()),
          status='cancelled', completion_reason='user_stop',
          completed_at=now(), retry_at=NULL,
          lease_owner=NULL, lease_expires_at=NULL, lease_version=lease_version+1,
          updated_at=now()
      WHERE id=${runId}
        AND organization_id=${organizationId}
        AND user_id=${userId}
        AND status NOT IN ('completed', 'failed', 'cancelled')
      RETURNING conversation_id, status`;
    if (!rows[0]) return false;
    await tx`UPDATE shell_approvals SET execution_stop_requested_at=COALESCE(execution_stop_requested_at,now())
      WHERE run_id=${runId} AND organization_id=${organizationId} AND user_id=${userId}
        AND ${managedApproval(tx)} AND status='approved'`;
    await tx`UPDATE shell_approvals SET status='rejected',decided_at=now(),error='Dibatalkan oleh pengguna.'
      WHERE run_id=${runId} AND organization_id=${organizationId} AND user_id=${userId} AND status='pending'`;
    await tx`
      INSERT INTO coding_run_events (
        conversation_id, organization_id, user_id, run_id, kind, payload
      ) VALUES (
        ${rows[0].conversation_id}, ${organizationId}, ${userId}, ${runId},
        'stop.requested', ${tx.json({ status: rows[0].status })}
      )`;
    await tx`INSERT INTO coding_run_events(conversation_id,organization_id,user_id,run_id,kind,payload)
      VALUES(${rows[0].conversation_id},${organizationId},${userId},${runId},'run.cancelled',${tx.json({ reason: "user_stop" })})`;
    return true;
  });
}

export async function requestAgentStop(organizationId: string, userId: string, agentId: string) {
  const runs = await sql`SELECT id FROM coding_runs WHERE agent_id=${agentId}
    AND organization_id=${organizationId} AND user_id=${userId}
    AND status NOT IN ('completed','failed','cancelled')`;
  for (const run of runs) await requestStop(organizationId, userId, run.id);
}

export async function beginToolExecution(input: {
  run: LeasedRun;
  toolCallId: string;
  operationKey: string;
  toolName: string;
  arguments: unknown;
}): Promise<{
  id: number;
  status: string;
  encryptedResult: string | null;
  created: boolean;
} | null> {
  const argsHash = sha256(JSON.stringify(input.arguments));
  return sql.begin(async (tx) => {
    const lease = await tx<any[]>`
      SELECT id FROM coding_runs
      WHERE id=${input.run.id}
        AND organization_id=${input.run.organizationId} AND user_id=${input.run.userId}
        AND agent_id=${input.run.agentId} AND conversation_id=${input.run.conversationId} AND runtime=${input.run.runtime}
        AND status='running'
        AND lease_owner=${input.run.leaseOwner}
        AND lease_version=${input.run.leaseVersion}
        AND stop_requested_at IS NULL
        AND lease_expires_at>clock_timestamp()
      FOR UPDATE`;
    if (!lease[0]) return null;
    const inserted = await tx<any[]>`
      INSERT INTO agent_tool_executions (
        organization_id, user_id, run_id, tool_call_id, operation_key,
        tool_name, arguments_hash, status, started_at
      ) VALUES (
        ${input.run.organizationId}, ${input.run.userId}, ${input.run.id}, ${input.toolCallId},
        ${input.operationKey}, ${input.toolName}, ${argsHash}, 'running', now()
      )
      ON CONFLICT (run_id, operation_key) DO NOTHING
      RETURNING id, status, encrypted_result`;
    if (inserted[0]) {
      return {
        id: Number(inserted[0].id),
        status: inserted[0].status,
        encryptedResult: null,
        created: true,
      };
    }
    const existing = await tx<any[]>`
      SELECT id, status, encrypted_result, tool_name, arguments_hash
      FROM agent_tool_executions
      WHERE run_id=${input.run.id} AND organization_id=${input.run.organizationId}
        AND user_id=${input.run.userId} AND operation_key=${input.operationKey}`;
    if (!existing[0]) return null;
    if (existing[0].tool_name !== input.toolName || existing[0].arguments_hash !== argsHash) {
      throw new Error("Stored tool operation name or argument hash mismatch.");
    }
    return {
      id: Number(existing[0].id),
      status: existing[0].status,
      encryptedResult: existing[0].encrypted_result,
      created: false,
    };
  });
}

export async function finishToolExecution(input: {
  run: LeasedRun;
  executionId: number;
  status: "completed" | "failed" | "uncertain";
  result?: unknown;
  errorCode?: string;
}): Promise<boolean> {
  const rows = await sql<any[]>`
    UPDATE agent_tool_executions execution
    SET status=${input.status},
        encrypted_result=${input.result === undefined ? null : encryptSecret(JSON.stringify(input.result))},
        error_code=${input.errorCode ?? null},
        completed_at=now()
    FROM coding_runs run
    WHERE execution.id=${input.executionId}
      AND execution.run_id=${input.run.id}
      AND execution.status='running'
      AND run.id=execution.run_id
      AND run.organization_id=${input.run.organizationId} AND run.user_id=${input.run.userId}
      AND run.agent_id=${input.run.agentId} AND run.conversation_id=${input.run.conversationId} AND run.runtime=${input.run.runtime}
      AND run.status='running'
      AND run.lease_owner=${input.run.leaseOwner}
      AND run.lease_version=${input.run.leaseVersion}
      AND run.stop_requested_at IS NULL
      AND run.lease_expires_at>clock_timestamp()
    RETURNING execution.id`;
  return rows.length === 1;
}
