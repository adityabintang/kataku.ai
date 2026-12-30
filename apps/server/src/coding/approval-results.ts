import { publishSourceArtifacts } from "../artifact-tools";
import { linkMessageArtifacts } from "../artifacts";
import {
  canonicalArguments,
  ambiguousMutationResult,
  recoveryPauseFrom,
  RunRecoveryPause,
} from "../agent-runtime/decisions";
import { decodeCheckpoint, encodeCheckpoint } from "../agent-runtime/checkpoint";
import { parseRuntimeName } from "../agent-runtime/runtime";
import { bindApprovalResult } from "../agent-runtime/approval-bridge";
import { managedApproval } from "./approval-scope";
import { decryptSecret, encryptSecret, sha256 } from "../crypto";
import { sql, withTenant } from "../db";
import type { ChatContinuation } from "../engine";
import { normalizeMarkdownAnswer } from "../markdown";
import { summarizeToolOutput } from "./agent-run";
import type { Contents, describeChanges } from "./changes";
import type { ProjectScope } from "./projects";
import type { ToolExecutionResult } from "./types";
import { sanitizeOutput } from "./workspace";

export interface ApprovalResultSnapshot {
  schemaVersion: 1;
  toolName: string;
  argumentsHash: string;
  result: ToolExecutionResult | null;
  patch?: ReturnType<typeof describeChanges>;
  appliedFiles: Contents[];
}

export function approvalSnapshot(
  a: any,
  result: ToolExecutionResult | null,
  patch?: ApprovalResultSnapshot["patch"],
  appliedFiles: Contents[] = [],
): ApprovalResultSnapshot {
  return {
    schemaVersion: 1,
    toolName: a.tool_name,
    argumentsHash: sha256(canonicalArguments(a.tool_args)),
    result,
    patch,
    appliedFiles,
  };
}

/** The definitive result and terminal approval status must share this transaction. */
export async function saveApprovalResult(db: typeof sql, a: any, snapshot: ApprovalResultSnapshot) {
  if (
    snapshot.schemaVersion !== 1 ||
    snapshot.toolName !== a.tool_name ||
    snapshot.argumentsHash !== sha256(canonicalArguments(a.tool_args))
  ) {
    throw new RunRecoveryPause(
      "operation_mismatch",
      "Approval proof does not match its authorized operation.",
    );
  }
  if (
    snapshot.result &&
    ((!snapshot.result.ok && !snapshot.result.error?.code) ||
      ambiguousMutationResult({ name: a.tool_name }, JSON.stringify(snapshot.result)))
  ) {
    throw new RunRecoveryPause(
      "operation_uncertain",
      "An ambiguous approval result cannot be saved as definitive proof.",
    );
  }
  let output: string | null = null;
  if (snapshot.result) {
    const result = snapshot.result;
    const text =
      a.kind === "shell"
        ? [result.stdout, result.stderr].filter(Boolean).join("\n")
        : result.stdout || JSON.stringify(result.data ?? result.error ?? {});
    output = sanitizeOutput(text).text;
  }
  const status = snapshot.result === null ? "rejected" : snapshot.result.ok ? "executed" : "failed";
  const [saved] =
    await db`UPDATE shell_approvals SET status=${status},execution_uncertain=false,result=${output},
    error=${snapshot.result && !snapshot.result.ok ? sanitizeOutput(snapshot.result.error?.message ?? output ?? "").text : null},
    executed_at=${snapshot.result ? new Date() : null},execution_owner=NULL,execution_expires_at=NULL
    WHERE id=${a.id} AND organization_id=${a.organization_id} AND user_id=${a.user_id}
      AND ${managedApproval(db)} AND kind=${a.kind} AND conversation_id=${a.conversation_id}
      AND status=${snapshot.result === null ? "rejected" : "approved"}
      AND (${snapshot.result === null} OR (execution_owner=${a.execution_owner ?? null} AND execution_version=${Number(a.execution_version ?? -1)}
        AND execution_expires_at>clock_timestamp() AND execution_uncertain=true))
      RETURNING id,execution_stop_requested_at`;
  if (!saved)
    throw new RunRecoveryPause(
      "operation_mismatch",
      "Approval result no longer matches its claimed execution.",
    );
  await db`INSERT INTO coding_approval_results(approval_id,organization_id,user_id,encrypted_result)
    VALUES(${a.id},${a.organization_id},${a.user_id},${encryptSecret(JSON.stringify(snapshot))})`;
  return saved;
}

/** Idempotent publication: no workspace method, command or other external effect is called here. */
export async function finalizeApprovalResult(scope: ProjectScope, approvalId: string) {
  return withTenant(scope.orgId, scope.userId, async (db) => {
    await db`SELECT pg_advisory_xact_lock(hashtextextended(${scope.conversationId},0))`;
    const [conversation] = await db`SELECT id FROM conversations WHERE id=${scope.conversationId}
      AND organization_id=${scope.orgId} AND user_id=${scope.userId} FOR UPDATE`;
    if (!conversation) return false;
    const [target] = await db`SELECT run_id FROM shell_approvals WHERE id=${approvalId}
      AND organization_id=${scope.orgId} AND user_id=${scope.userId} AND conversation_id=${scope.conversationId}`;
    if (!target) return false;
    const [run] = target.run_id
      ? await db`SELECT * FROM coding_runs WHERE id=${target.run_id}
      AND organization_id=${scope.orgId} AND user_id=${scope.userId} AND conversation_id=${scope.conversationId}
      FOR NO KEY UPDATE`
      : [];
    const [a] =
      await db`SELECT a.*,r.encrypted_result,r.finalized_at FROM shell_approvals a JOIN coding_approval_results r ON r.approval_id=a.id
      WHERE a.id=${approvalId} AND r.organization_id=${scope.orgId} AND r.user_id=${scope.userId} FOR UPDATE OF a,r`;
    if (
      !a ||
      a.finalized_at ||
      a.execution_uncertain ||
      !["executed", "failed", "rejected"].includes(a.status)
    )
      return false;
    if (target.run_id && !run) return false;
    if (run && (run.status !== "waiting" || run.stop_requested_at || run.lease_owner)) {
      // A cancelled/replaced branch must not receive output on the current active branch.
      if (run.status === "cancelled")
        await db`UPDATE coding_approval_results SET finalized_at=now()
        WHERE approval_id=${a.id} AND organization_id=${scope.orgId} AND user_id=${scope.userId}`;
      return false;
    }
    const snapshot = JSON.parse(decryptSecret(a.encrypted_result)) as ApprovalResultSnapshot;
    if (
      snapshot.schemaVersion !== 1 ||
      snapshot.toolName !== a.tool_name ||
      snapshot.argumentsHash !== sha256(canonicalArguments(a.tool_args)) ||
      (snapshot.result === null ? "rejected" : snapshot.result.ok ? "executed" : "failed") !==
        a.status
    ) {
      throw new RunRecoveryPause(
        "operation_mismatch",
        "Saved approval proof does not match the current operation.",
      );
    }
    const [turn] = run?.assistant_message_id
      ? await db`SELECT chat_mode,reasoning_effort FROM messages
        WHERE id=${run.assistant_message_id} AND conversation_id=${scope.conversationId}
          AND EXISTS(SELECT 1 FROM conversations c WHERE c.id=${scope.conversationId}
            AND c.organization_id=${scope.orgId} AND c.user_id=${scope.userId})`
      : [];
    const outputs = new Map<string, string>();
    if (snapshot.result?.ok && turn?.chat_mode === "agent" && a.workspace_id) {
      await publishSourceArtifacts(
        scope,
        `workspace:${a.workspace_id}`,
        snapshot.appliedFiles,
        outputs,
        db,
      );
    }
    const event = async (kind: string, payload: object = {}) => {
      await db`INSERT INTO coding_run_events(conversation_id,organization_id,user_id,run_id,kind,payload)
        VALUES(${scope.conversationId},${scope.orgId},${scope.userId},${a.run_id},${kind},${db.json(JSON.parse(JSON.stringify(payload)))})`;
    };
    if (snapshot.result?.ok && snapshot.patch?.changes.length) {
      await db`INSERT INTO coding_file_changes(conversation_id,organization_id,user_id,run_id,approval_id,stage,changes)
        VALUES(${scope.conversationId},${scope.orgId},${scope.userId},${a.run_id},${a.id},'applied',${db.json(snapshot.patch.changes)})`;
      await event("diff.applied", { changes: snapshot.patch.changes, approval: a.id });
    }
    if (snapshot.result?.exitCode != null)
      await event("command.exit", {
        task: a.tool_call_id ?? a.id,
        exitCode: snapshot.result.exitCode,
      });
    const summary =
      a.status === "executed"
        ? a.tool_name === "apply_patch"
          ? `Perubahan tersimpan. ${a.command}`
          : a.tool_name === "command_run" || a.tool_name === "run_shell_command"
            ? "Perintah selesai. Lihat hasilnya di terminal."
            : "Operasi selesai."
        : a.error || "Operasi ditolak.";
    const [message] =
      await db`INSERT INTO messages(conversation_id,role,content,source,chat_mode,reasoning_effort)
      VALUES(${scope.conversationId},'assistant',${normalizeMarkdownAnswer(summary)},'dashboard',${turn?.chat_mode ?? null},${turn?.reasoning_effort ?? null}) RETURNING id`;
    await linkMessageArtifacts(db, scope, message.id, "output", [...outputs.values()]);
    if (run) await bindApprovalResult(db, run, a, snapshot, [...outputs.values()]);
    await db`UPDATE coding_approval_results SET finalized_at=now(),message_id=${message.id}
      WHERE approval_id=${a.id} AND organization_id=${scope.orgId} AND user_id=${scope.userId}`;
    await db`UPDATE conversations SET updated_at=now()
      WHERE id=${scope.conversationId} AND organization_id=${scope.orgId} AND user_id=${scope.userId}`;
    if (!run) return true;
    const executed = snapshot.result ? summarizeToolOutput(JSON.stringify(snapshot.result)) : {};
    await db`UPDATE coding_runs SET events=events || ${db.json([{ ...executed, type: "tool_finished", toolCallId: a.tool_call_id, toolName: a.tool_name, status: a.status === "executed" ? "done" : a.status, ...(a.error ? { error: a.error } : {}), at: new Date().toISOString() }])}::jsonb
      WHERE id=${run.id} AND organization_id=${scope.orgId} AND user_id=${scope.userId}
        AND conversation_id=${scope.conversationId}`;
    const decisions =
      await db`SELECT a.id,a.tool_call_id,a.status,a.result,a.execution_uncertain,a.execution_stop_requested_at,r.approval_id AS result_id,r.finalized_at
      FROM shell_approvals a LEFT JOIN coding_approval_results r ON r.approval_id=a.id
      WHERE a.run_id=${run.id} AND a.organization_id=${scope.orgId} AND a.user_id=${scope.userId}
        AND (r.approval_id IS NULL OR (r.organization_id=${scope.orgId} AND r.user_id=${scope.userId}))
      ORDER BY a.created_at,a.id`;
    if (decisions.some((d) => ["pending", "approved"].includes(d.status) || d.execution_uncertain))
      return true;
    // New durable results must all publish before the next model gets a turn.
    if (decisions.some((d) => d.result_id && d.finalized_at === null)) return true;
    const status = decisions.some((d) => d.status === "failed")
      ? "failed"
      : decisions.some(
            (d) => ["rejected", "expired"].includes(d.status) || d.execution_stop_requested_at,
          )
        ? "cancelled"
        : "completed";
    let ready = false;
    if (status === "completed" && run.continuation?.encrypted) {
      const resume = JSON.parse(decryptSecret(run.continuation.encrypted)) as ChatContinuation;
      const published =
        await db`SELECT l.revision_id FROM coding_approval_results r JOIN shell_approvals a ON a.id=r.approval_id
        JOIN chat_message_artifacts l ON l.message_id=r.message_id AND l.kind='output'
        JOIN chat_artifact_revisions ar ON ar.id=l.revision_id
        JOIN chat_artifacts artifact ON artifact.id=ar.artifact_id
        JOIN messages linked_message ON linked_message.id=l.message_id
        JOIN conversations linked_conversation ON linked_conversation.id=linked_message.conversation_id
        WHERE a.run_id=${run.id} AND a.organization_id=${scope.orgId} AND a.user_id=${scope.userId}
          AND r.organization_id=${scope.orgId} AND r.user_id=${scope.userId}
          AND artifact.organization_id=${scope.orgId} AND artifact.user_id=${scope.userId}
          AND linked_conversation.organization_id=${scope.orgId}
          AND linked_conversation.user_id=${scope.userId}`;
      resume.outputRevisionIds = [
        ...new Set([...(resume.outputRevisionIds ?? []), ...published.map((r) => r.revision_id)]),
      ];
      resume.documentBases = [
        ...new Set([...(resume.documentBases ?? []), ...published.map((r) => r.revision_id)]),
      ];
      resume.runtime = run.runtime;
      for (const decision of decisions) {
        const msg = [...resume.messages]
          .reverse()
          .find((m) => m.role === "tool" && m.toolCallId === decision.tool_call_id);
        if (msg) msg.content = JSON.stringify({ ok: true, result: decision.result });
      }
      if (resume.remaining > 0) {
        const [previous] = await db`SELECT encrypted_state,project_revision FROM agent_checkpoints
            WHERE run_id=${run.id} AND version=${run.checkpoint_version}
              AND organization_id=${scope.orgId} AND user_id=${scope.userId}`;
        if (!previous)
          throw new RunRecoveryPause(
            "operation_uncertain",
            "Approval publication needs its owning run checkpoint.",
          );
        const checkpoint = decodeCheckpoint(
          previous.encrypted_state,
          parseRuntimeName(run.runtime),
        );
        const native =
          run.runtime === "openai-agents" &&
          checkpoint.resumeStrategy === "run-state" &&
          Boolean(checkpoint.serializedRunState);
        Object.assign(checkpoint, {
          messages: resume.messages,
          documentBases: resume.documentBases,
          outputRevisionIds: resume.outputRevisionIds,
          workspaceId: resume.workspaceId,
          resumeStrategy: native ? "run-state" : "history",
        });
        if (!native) {
          delete checkpoint.sdkSessionItems;
          delete checkpoint.serializedRunState;
        }
        await db`INSERT INTO agent_checkpoints(organization_id,user_id,run_id,version,encrypted_state,project_revision)
          VALUES(${scope.orgId},${scope.userId},${run.id},${Number(run.checkpoint_version) + 1},${encodeCheckpoint(checkpoint)},${previous.project_revision})`;
        await db`UPDATE coding_runs SET status=${run.persistent ? "queued" : "paused"},continuation=${db.json({ encrypted: encryptSecret(JSON.stringify(resume)) })},checkpoint_version=checkpoint_version+1,
          lease_version=lease_version+1,completed_at=NULL,completion_reason=${run.persistent ? null : "approval_ready"},error=NULL,updated_at=now()
          WHERE id=${run.id} AND organization_id=${scope.orgId} AND user_id=${scope.userId}
            AND conversation_id=${scope.conversationId}`;
        await event(run.persistent ? "run.resumed" : "run.paused", {
          source: "approval",
          reason: run.persistent ? "approval_completed" : "approval_ready",
        });
        ready = true;
      }
    }
    if (!ready) {
      await db`UPDATE coding_runs SET status=${status},continuation=NULL,completed_at=now(),updated_at=now()
        WHERE id=${run.id} AND organization_id=${scope.orgId} AND user_id=${scope.userId}
          AND conversation_id=${scope.conversationId}`;
      await event("run." + status);
    }
    return true;
  });
}

export async function recoverApprovalResults(scope: ProjectScope) {
  const rows = await withTenant(
    scope.orgId,
    scope.userId,
    (
      db,
    ) => db`SELECT r.approval_id FROM coding_approval_results r JOIN shell_approvals a ON a.id=r.approval_id
    WHERE r.organization_id=${scope.orgId} AND r.user_id=${scope.userId} AND a.conversation_id=${scope.conversationId} AND r.finalized_at IS NULL ORDER BY r.created_at,r.approval_id LIMIT 50`,
  );
  for (const row of rows) {
    try {
      await finalizeApprovalResult(scope, row.approval_id);
    } catch (error) {
      const pause = recoveryPauseFrom(error);
      if (!pause) throw error;
      await withTenant(scope.orgId, scope.userId, async (db) => {
        await db`UPDATE coding_runs SET status='paused',completion_reason=${pause.code},error=${pause.message},updated_at=now()
          WHERE organization_id=${scope.orgId} AND user_id=${scope.userId} AND conversation_id=${scope.conversationId} AND status='waiting'
          AND id=(SELECT run_id FROM shell_approvals WHERE id=${row.approval_id})`;
      });
    }
  }
}

/** Worker recovery scans only definitive unpublished results, never approvals in flight. */
export async function recoverPendingApprovalResults() {
  const scopes =
    await sql`SELECT DISTINCT r.organization_id,r.user_id,a.conversation_id FROM coding_approval_results r
    JOIN shell_approvals a ON a.id=r.approval_id
    LEFT JOIN coding_runs run ON run.id=a.run_id
    WHERE r.finalized_at IS NULL AND a.execution_uncertain=false AND a.status IN ('executed','failed','rejected')
      AND (a.run_id IS NULL OR (run.status IN ('waiting','cancelled') AND run.lease_owner IS NULL)) LIMIT 25`;
  for (const row of scopes)
    await recoverApprovalResults({
      orgId: row.organization_id,
      userId: row.user_id,
      conversationId: row.conversation_id,
    });
}
