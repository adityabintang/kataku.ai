import { decryptSecret, encryptSecret, sha256 } from "../crypto";
import { sql } from "../db";
import type { ToolCall } from "../llm";
import type { ApprovalResultSnapshot } from "../coding/approval-results";
import {
  canonicalArguments,
  operationKey,
  RunRecoveryPause,
  type RunDecision,
  type RunOperationOwner,
} from "./decisions";

function jsonRecord(value: string): Record<string, any> {
  try {
    const record: unknown = JSON.parse(value);
    if (!record || typeof record !== "object" || Array.isArray(record))
      throw new Error("Invalid record");
    return record as Record<string, any>;
  } catch {
    throw new RunRecoveryPause(
      "operation_mismatch",
      "Approval recovery contains an invalid record; its operation will not be dispatched.",
    );
  }
}

function encryptedRecord(value: string): Record<string, any> {
  try {
    return jsonRecord(decryptSecret(value));
  } catch (error) {
    if (error instanceof RunRecoveryPause) throw error;
    throw new RunRecoveryPause(
      "operation_mismatch",
      "Approval recovery proof cannot be read; its operation will not be dispatched.",
    );
  }
}

/** Called inside the scoped approval-publication transaction, after proof validation.
 * Replace the cached proposal with the actual result; no dispatcher is invoked. */
export async function bindApprovalResult(
  db: typeof sql,
  run: any,
  approval: any,
  proof: ApprovalResultSnapshot,
  outputRevisionIds: string[],
) {
  if (run.runtime !== "openai-agents") return;
  const rows =
    await db`SELECT e.id,e.tool_name,e.arguments_hash,e.status,e.encrypted_result,r.encrypted_receipt
    FROM agent_operation_receipts r JOIN agent_tool_executions e ON e.id=r.execution_id AND e.run_id=r.run_id
    WHERE r.run_id=${run.id} AND r.organization_id=${run.organization_id} AND r.user_id=${run.user_id}
      AND e.organization_id=${run.organization_id} AND e.user_id=${run.user_id}
      AND r.kind='approval-proposal' AND r.resource_id=${approval.id} FOR UPDATE OF e`;
  // Historical non-ledger approvals retain their existing publication path.
  if (!rows.length) return;
  if (rows.length !== 1)
    throw new RunRecoveryPause(
      "operation_mismatch",
      "Approval result has more than one owning operation.",
    );
  const row = rows[0];
  const receipt = encryptedRecord(row.encrypted_receipt);
  if (
    row.tool_name !== approval.tool_name ||
    row.arguments_hash !== proof.argumentsHash ||
    receipt.workspaceId !== approval.workspace_id ||
    (receipt.cwd !== undefined &&
      (receipt.cwd !== approval.cwd || receipt.command !== approval.command)) ||
    typeof receipt.output !== "string"
  ) {
    throw new RunRecoveryPause(
      "operation_mismatch",
      "Approval result does not match the recorded proposal operation.",
    );
  }
  const previous = row.encrypted_result ? encryptedRecord(row.encrypted_result) : undefined;
  if (row.status === "completed" && previous?.output !== receipt.output) {
    throw new RunRecoveryPause(
      "operation_mismatch",
      "The recorded proposal result changed before approval publication.",
    );
  }
  const output = JSON.stringify(
    proof.result ?? {
      ok: false,
      error: {
        code: "approval_rejected",
        message: "Operasi ditolak pengguna dan tidak dijalankan.",
      },
    },
  );
  const recoveryState = {
    ...previous?.recoveryState,
    ...(approval.workspace_id ? { workspaceId: approval.workspace_id } : {}),
    outputRevisionIds: [
      ...new Set([...(previous?.recoveryState?.outputRevisionIds ?? []), ...outputRevisionIds]),
    ],
    documentBases: [
      ...new Set([...(previous?.recoveryState?.documentBases ?? []), ...outputRevisionIds]),
    ],
  };
  await db`UPDATE agent_tool_executions SET status='completed',completed_at=now(),error_code=NULL,
    encrypted_result=${encryptSecret(JSON.stringify({ output, recoveryState }))}
    WHERE id=${row.id} AND run_id=${run.id}
      AND organization_id=${run.organization_id} AND user_id=${run.user_id}`;
}

/** A native SDK approval is only a continuation permission after Kataku has
 * already applied the exact reviewed operation and atomically published proof. */
export async function resolveAppliedApproval(
  owner: RunOperationOwner,
  call: ToolCall,
  decision: RunDecision,
): Promise<"pending" | "applied"> {
  const position = decision.result.toolCalls.findIndex(
    (item) =>
      item.id === call.id &&
      item.name === call.name &&
      canonicalArguments(item.arguments) === canonicalArguments(call.arguments),
  );
  if (position < 0)
    throw new RunRecoveryPause(
      "operation_mismatch",
      "Native approval does not belong to the pending model decision.",
    );
  const key = operationKey(owner.id, decision, position);
  const rows =
    await sql`SELECT a.status,a.execution_uncertain,a.execution_stop_requested_at,a.workspace_id,a.cwd,a.command,
    e.encrypted_result,e.status AS operation_status,r.encrypted_receipt,p.encrypted_result AS proof,p.finalized_at
    FROM coding_runs run JOIN agent_tool_executions e ON e.run_id=run.id
    JOIN agent_operation_receipts r ON r.execution_id=e.id AND r.run_id=run.id AND r.kind='approval-proposal'
    JOIN shell_approvals a ON a.id::text=r.resource_id AND a.run_id=run.id
    LEFT JOIN coding_approval_results p ON p.approval_id=a.id
    WHERE run.id=${owner.id} AND run.organization_id=${owner.organizationId} AND run.user_id=${owner.userId}
      AND run.agent_id=${owner.agentId} AND run.conversation_id=${owner.conversationId} AND run.runtime=${owner.runtime}
      AND run.status='running' AND run.stop_requested_at IS NULL AND run.lease_owner=${owner.leaseOwner}
      AND run.lease_version=${owner.leaseVersion} AND run.lease_expires_at>clock_timestamp()
      AND e.operation_key=${key} AND e.tool_name=${call.name} AND e.arguments_hash=${sha256(canonicalArguments(call.arguments))}
      AND e.organization_id=run.organization_id AND e.user_id=run.user_id
      AND r.organization_id=run.organization_id AND r.user_id=run.user_id
      AND (p.approval_id IS NULL OR (p.organization_id=run.organization_id AND p.user_id=run.user_id))
      AND a.organization_id=run.organization_id AND a.user_id=run.user_id AND a.agent_id=run.agent_id
      AND a.conversation_id=run.conversation_id AND a.tool_name=${call.name} AND a.tool_call_id=${call.id}
      AND a.tool_args=${sql.json(JSON.parse(JSON.stringify(call.arguments)))}`;
  if (rows.length !== 1)
    throw new RunRecoveryPause(
      "operation_mismatch",
      "Native approval has no unique operation-bound server record.",
    );
  const row = rows[0];
  if (row.execution_uncertain || row.execution_stop_requested_at)
    throw new RunRecoveryPause(
      "operation_uncertain",
      "Native approval execution is stopped or requires reconciliation.",
    );
  if (["pending", "approved"].includes(row.status)) return "pending";
  if (
    row.status !== "executed" ||
    !row.proof ||
    !row.finalized_at ||
    row.operation_status !== "completed" ||
    !row.encrypted_result
  ) {
    throw new RunRecoveryPause(
      "operation_uncertain",
      "Native approval has no published successful result; its operation will not be dispatched.",
    );
  }
  const proof = encryptedRecord(row.proof) as unknown as ApprovalResultSnapshot;
  const cached = encryptedRecord(row.encrypted_result);
  const receipt = encryptedRecord(row.encrypted_receipt);
  if (
    proof.schemaVersion !== 1 ||
    proof.toolName !== call.name ||
    proof.argumentsHash !== sha256(canonicalArguments(call.arguments)) ||
    proof.result?.ok !== true ||
    receipt.workspaceId !== row.workspace_id ||
    (receipt.cwd !== undefined && (receipt.cwd !== row.cwd || receipt.command !== row.command)) ||
    typeof cached.output !== "string" ||
    canonicalArguments(jsonRecord(cached.output)) !== canonicalArguments(proof.result)
  ) {
    throw new RunRecoveryPause(
      "operation_mismatch",
      "The applied result does not match native approval proof.",
    );
  }
  return "applied";
}
