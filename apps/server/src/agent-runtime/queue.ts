import { type ChatMode, linkMessageArtifacts } from "../artifacts";
import { setActiveLeaf } from "../branches";
import { decryptSecret, encryptSecret, sha256 } from "../crypto";
import { sql, withTenant } from "../db";
import type { RunEvent } from "@kataku/shared-types";
import type { AgentCheckpointState, LeasedRun, TokenUsage } from "./types";

export class ActiveRunConflictError extends Error {
  constructor(readonly runId: string) {
    super("Percakapan sudah memiliki run aktif.");
  }
}

function mapLeasedRun(row: any): LeasedRun {
  return {
    id: row.id,
    organizationId: row.organization_id,
    userId: row.user_id,
    agentId: row.agent_id,
    conversationId: row.conversation_id,
    leaseOwner: row.lease_owner,
    leaseVersion: Number(row.lease_version),
    checkpointVersion: Number(row.checkpoint_version),
    stopRequestedAt: row.stop_requested_at?.toISOString?.() ?? row.stop_requested_at ?? null,
  };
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
  mode?: ChatMode;
  reasoningEffort?: string;
  /** Start a new version: move the active leaf here before appending (null starts a new root). */
  branchFrom?: string | null;
  /** Retry: answer this stored message instead of inserting a copy. */
  replyTo?: string;
}): Promise<{ runId: string; messageId: string; created: boolean }> {
  return withTenant(input.organizationId, input.userId, async (tx) => {
    const conversations = await tx<any[]>`
      SELECT id FROM conversations
      WHERE id=${input.conversationId}
        AND organization_id=${input.organizationId}
        AND user_id=${input.userId}
      FOR UPDATE`;
    if (!conversations[0]) throw new Error("Percakapan tidak ditemukan.");
    const existing = await tx<any[]>`
      SELECT id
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
      await setActiveLeaf(input.conversationId, input.branchFrom, tx);
    }
    const messages = input.replyTo
      ? [{ id: input.replyTo }]
      : await tx<any[]>`
        INSERT INTO messages (conversation_id, role, content, source, chat_mode, reasoning_effort)
        VALUES (${input.conversationId}, 'user', ${input.content}, ${input.source},
          ${input.mode ?? null}, ${input.reasoningEffort ?? null})
        RETURNING id`;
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
      await tx`UPDATE conversations SET chat_mode=${input.mode}, updated_at=now() WHERE id=${input.conversationId}`;
    }
    const runs = await tx<any[]>`
      INSERT INTO coding_runs (
        organization_id, agent_id, conversation_id, user_id, status, request_id,
        persistent, last_progress_at
      ) VALUES (
        ${input.organizationId}, ${input.agentId}, ${input.conversationId}, ${input.userId},
        'queued', ${input.requestId}, true, now()
      )
      RETURNING id`;
    if (input.initialState) {
      await tx`
        UPDATE coding_runs SET checkpoint_version=1 WHERE id=${runs[0].id}`;
      await tx`
        INSERT INTO agent_checkpoints (
          organization_id, user_id, run_id, version, encrypted_state, project_revision
        ) VALUES (
          ${input.organizationId}, ${input.userId}, ${runs[0].id}, 1,
          ${encryptSecret(JSON.stringify(input.initialState))},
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
  const leaseExpiresAt = new Date(Date.now() + leaseMs);
  const rows = await sql.begin(async (tx) => {
    const candidates = await tx<any[]>`
      SELECT id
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
          lease_expires_at=${leaseExpiresAt},
          heartbeat_at=now(),
          retry_at=NULL,
          updated_at=now()
      WHERE id=${candidates[0].id}
      RETURNING id, organization_id, user_id, agent_id, conversation_id, lease_owner,
                lease_version, checkpoint_version, stop_requested_at`;
  });
  return rows[0] ? mapLeasedRun(rows[0]) : null;
}

export async function renewLease(run: LeasedRun, leaseMs: number): Promise<boolean> {
  const rows = await sql<any[]>`
    UPDATE coding_runs
    SET heartbeat_at=now(), lease_expires_at=${new Date(Date.now() + leaseMs)}, updated_at=now()
    WHERE id=${run.id}
      AND status='running'
      AND lease_owner=${run.leaseOwner}
      AND lease_version=${run.leaseVersion}
      AND stop_requested_at IS NULL
    RETURNING id`;
  return rows.length === 1;
}

export async function loadLatestCheckpoint(run: LeasedRun): Promise<AgentCheckpointState | null> {
  const rows = await sql<any[]>`
    SELECT checkpoint.encrypted_state
    FROM agent_checkpoints checkpoint
    JOIN coding_runs run ON run.id=checkpoint.run_id
    WHERE checkpoint.run_id=${run.id}
      AND run.lease_owner=${run.leaseOwner}
      AND run.lease_version=${run.leaseVersion}
    ORDER BY checkpoint.version DESC
    LIMIT 1`;
  if (!rows[0]) return null;
  return JSON.parse(decryptSecret(rows[0].encrypted_state)) as AgentCheckpointState;
}

export async function appendRunEvent(
  run: LeasedRun,
  kind: string,
  payload: Record<string, unknown> = {},
): Promise<boolean> {
  const rows = await sql<any[]>`
    INSERT INTO coding_run_events (
      conversation_id, organization_id, user_id, run_id, kind, payload
    )
    SELECT conversation_id, organization_id, user_id, id, ${kind}, ${sql.json(payload as any)}
    FROM coding_runs
    WHERE id=${run.id}
      AND lease_owner=${run.leaseOwner}
      AND lease_version=${run.leaseVersion}
    RETURNING seq`;
  return rows.length === 1;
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
  const rows = await sql<any[]>`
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
      AND lease_owner=${input.run.leaseOwner}
      AND lease_version=${input.run.leaseVersion}
    RETURNING id`;
  return rows.length === 1;
}

export async function saveCheckpoint(
  run: LeasedRun,
  state: AgentCheckpointState,
): Promise<number | null> {
  return sql.begin(async (tx) => {
    const rows = await tx<any[]>`
      UPDATE coding_runs
      SET checkpoint_version=checkpoint_version + 1,
          last_progress_at=now(),
          updated_at=now()
      WHERE id=${run.id}
        AND status='running'
        AND lease_owner=${run.leaseOwner}
        AND lease_version=${run.leaseVersion}
        AND stop_requested_at IS NULL
      RETURNING checkpoint_version, organization_id, user_id`;
    if (!rows[0]) return null;
    const version = Number(rows[0].checkpoint_version);
    await tx`
      INSERT INTO agent_checkpoints (
        organization_id, user_id, run_id, version, encrypted_state, project_revision
      ) VALUES (
        ${rows[0].organization_id}, ${rows[0].user_id}, ${run.id}, ${version},
        ${encryptSecret(JSON.stringify(state))}, ${state.projectRevision ?? null}
      )`;
    return version;
  });
}

export async function scheduleRetry(
  run: LeasedRun,
  retryAt: Date,
  failureCode: string,
): Promise<boolean> {
  const rows = await sql<any[]>`
    UPDATE coding_runs
    SET status='retrying', retry_at=${retryAt}, failure_code=${failureCode},
        lease_owner=NULL, lease_expires_at=NULL, updated_at=now()
    WHERE id=${run.id}
      AND status='running'
      AND lease_owner=${run.leaseOwner}
      AND lease_version=${run.leaseVersion}
      AND stop_requested_at IS NULL
    RETURNING id`;
  return rows.length === 1;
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
    const rows = await tx<any[]>`
      UPDATE coding_runs
      SET status=${input.status},
          completion_reason=${input.reason},
          failure_code=${input.failureCode ?? null},
          input_tokens=${usage?.inputTokens ?? null},
          output_tokens=${usage?.outputTokens ?? null},
          total_tokens=${usage?.totalTokens ?? null},
          usage_estimated=${usage?.source === "estimated"},
          lease_owner=NULL,
          lease_expires_at=NULL,
          updated_at=now(),
          completed_at=${["completed", "failed", "cancelled"].includes(input.status) ? new Date() : null}
      WHERE id=${run.id}
        AND lease_owner=${run.leaseOwner}
        AND lease_version=${run.leaseVersion}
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

export async function resumeRun(input: {
  organizationId: string;
  userId: string;
  runId: string;
  instruction?: string;
}): Promise<boolean> {
  return withTenant(input.organizationId, input.userId, async (tx) => {
    const runs = await tx<any[]>`
      SELECT id, conversation_id, checkpoint_version, status, events
      FROM coding_runs
      WHERE id=${input.runId}
        AND organization_id=${input.organizationId}
        AND user_id=${input.userId}
        AND status IN ('failed', 'paused', 'waiting_input')
        AND checkpoint_version > 0
      FOR UPDATE`;
    if (!runs[0]) return false;
    const instruction = input.instruction?.trim();
    const waitingForInput = runs[0].status === "waiting_input";
    if (waitingForInput && !instruction) return false;
    const events = (runs[0].events ?? []) as RunEvent[];
    const pendingClarificationIndex = events.findIndex(
      (event) => event.type === "clarification" && event.clarification?.status === "pending",
    );
    if (waitingForInput && pendingClarificationIndex < 0) return false;
    let messageId: string | null = null;
    let checkpointVersion = Number(runs[0].checkpoint_version);
    if (instruction) {
      const checkpoints = await tx<any[]>`
        SELECT encrypted_state, project_revision
        FROM agent_checkpoints
        WHERE run_id=${input.runId}
        ORDER BY version DESC
        LIMIT 1`;
      if (!checkpoints[0]) return false;
      const state = JSON.parse(decryptSecret(checkpoints[0].encrypted_state)) as AgentCheckpointState;
      state.messages.push({ role: "user", content: instruction });
      checkpointVersion++;
      await tx`
        INSERT INTO agent_checkpoints (
          organization_id, user_id, run_id, version, encrypted_state, project_revision
        ) VALUES (
          ${input.organizationId}, ${input.userId}, ${input.runId}, ${checkpointVersion},
          ${encryptSecret(JSON.stringify(state))}, ${checkpoints[0].project_revision}
        )`;
      const messages = await tx<any[]>`
        INSERT INTO messages (conversation_id, role, content, source)
        VALUES (${runs[0].conversation_id}, 'user', ${instruction}, 'dashboard')
        RETURNING id`;
      messageId = messages[0].id;
    }
    if (pendingClarificationIndex >= 0) {
      const event = events[pendingClarificationIndex]!;
      events[pendingClarificationIndex] = {
        ...event,
        at: new Date().toISOString(),
        clarification: { ...event.clarification!, status: "answered" },
      };
    }
    const updated = await tx<any[]>`
      UPDATE coding_runs
      SET status='queued', retry_at=NULL, failure_code=NULL, error=NULL,
          completion_reason=NULL, completed_at=NULL, stop_requested_at=NULL,
          events=${tx.json(JSON.parse(JSON.stringify(events)))},
          checkpoint_version=${checkpointVersion},
          lease_owner=NULL, lease_expires_at=NULL, updated_at=now()
      WHERE id=${input.runId}
      RETURNING id`;
    await tx`
      INSERT INTO coding_run_events (
        conversation_id, organization_id, user_id, run_id, kind, payload
      ) VALUES (
        ${runs[0].conversation_id}, ${input.organizationId}, ${input.userId}, ${input.runId},
        'run.resumed', ${tx.json({ messageId })}
      )`;
    return updated.length === 1;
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
    const rows = await tx<any[]>`
      UPDATE coding_runs
      SET stop_requested_at=COALESCE(stop_requested_at, now()),
          status=CASE
            WHEN status IN ('queued', 'retrying', 'waiting', 'waiting_input', 'paused') THEN 'cancelled'
            ELSE status
          END,
          completed_at=CASE
            WHEN status IN ('queued', 'retrying', 'waiting', 'waiting_input', 'paused') THEN now()
            ELSE completed_at
          END,
          updated_at=now()
      WHERE id=${runId}
        AND organization_id=${organizationId}
        AND user_id=${userId}
        AND status NOT IN ('completed', 'failed', 'cancelled')
      RETURNING conversation_id, status`;
    if (!rows[0]) return false;
    await tx`
      INSERT INTO coding_run_events (
        conversation_id, organization_id, user_id, run_id, kind, payload
      ) VALUES (
        ${rows[0].conversation_id}, ${organizationId}, ${userId}, ${runId},
        'stop.requested', ${tx.json({ status: rows[0].status })}
      )`;
    return true;
  });
}

export async function beginToolExecution(input: {
  run: LeasedRun;
  toolCallId: string;
  operationKey: string;
  toolName: string;
  arguments: unknown;
}): Promise<{ id: number; status: string; encryptedResult: string | null; created: boolean } | null> {
  const argsHash = sha256(JSON.stringify(input.arguments));
  return sql.begin(async (tx) => {
    const lease = await tx<any[]>`
      SELECT id FROM coding_runs
      WHERE id=${input.run.id}
        AND status='running'
        AND lease_owner=${input.run.leaseOwner}
        AND lease_version=${input.run.leaseVersion}
        AND stop_requested_at IS NULL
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
      return { id: Number(inserted[0].id), status: inserted[0].status, encryptedResult: null, created: true };
    }
    const existing = await tx<any[]>`
      SELECT id, status, encrypted_result
      FROM agent_tool_executions
      WHERE run_id=${input.run.id} AND operation_key=${input.operationKey}`;
    if (!existing[0]) return null;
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
      AND run.id=execution.run_id
      AND run.status='running'
      AND run.lease_owner=${input.run.leaseOwner}
      AND run.lease_version=${input.run.leaseVersion}
      AND run.stop_requested_at IS NULL
    RETURNING execution.id`;
  return rows.length === 1;
}
