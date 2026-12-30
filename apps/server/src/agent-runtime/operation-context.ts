import { AsyncLocalStorage } from "node:async_hooks";
import { encryptSecret } from "../crypto";
import type { sql } from "../db";
import type { ToolCall } from "../llm";
import { RunRecoveryPause, type RunOperationOwner, type ToolRecoveryState } from "./decisions";

export interface OperationReceipt {
  kind:
    | "artifact"
    | "project-create"
    | "project-patch"
    | "approval-proposal"
    | "project-migration-stage";
  resourceId: string;
  data: Record<string, unknown>;
}

export interface ReconciledOperation {
  output: string;
  recoveryState?: ToolRecoveryState;
}

interface OperationContext {
  owner: RunOperationOwner;
  key: string;
  executionId: number;
  call: ToolCall;
}

const operationContext = new AsyncLocalStorage<OperationContext>();

export function withOperationContext<T>(context: OperationContext, work: () => Promise<T>) {
  return operationContext.run(context, work);
}

/** Used by application-owned commit/publication steps that run after the SDK tool loop. */
export async function assertRunOwnership(db: typeof sql, owner: RunOperationOwner) {
  const [owned] = await db`SELECT id FROM coding_runs WHERE id=${owner.id}
    AND organization_id=${owner.organizationId} AND user_id=${owner.userId}
    AND agent_id=${owner.agentId} AND conversation_id=${owner.conversationId} AND runtime=${owner.runtime}
    AND status='running' AND stop_requested_at IS NULL AND lease_version=${owner.leaseVersion}
    AND ((${owner.leaseOwner}::text IS NOT NULL AND lease_owner=${owner.leaseOwner} AND lease_expires_at>clock_timestamp())
      OR (${owner.leaseOwner}::text IS NULL AND lease_owner IS NULL AND persistent=false)) FOR SHARE`;
  if (!owned)
    throw new RunRecoveryPause(
      "lease_lost",
      "Run ownership was lost before committing the application operation.",
    );
}

/** Must share the transaction that changes the domain row; no receipt is proof otherwise. */
export async function recordOperationReceipt(
  db: typeof sql,
  scope: { orgId: string; userId: string },
  receipt: OperationReceipt,
) {
  const context = await assertOperationOwnership(db, scope);
  if (!context) return;
  const o = context.owner;
  await db`INSERT INTO agent_operation_receipts(organization_id,user_id,run_id,execution_id,operation_key,kind,resource_id,encrypted_receipt)
    VALUES(${o.organizationId},${o.userId},${o.id},${context.executionId},${context.key},${receipt.kind},${receipt.resourceId},${encryptSecret(JSON.stringify(receipt.data))})
    ON CONFLICT(execution_id,kind,resource_id) DO NOTHING`;
}

/** Acquire the run fence before locking domain rows, preserving a consistent lock order. */
export async function assertOperationOwnership(
  db: typeof sql,
  scope: { orgId: string; userId: string },
) {
  const context = operationContext.getStore();
  if (!context) return;
  const o = context.owner;
  if (scope.orgId !== o.organizationId || scope.userId !== o.userId) {
    throw new RunRecoveryPause(
      "operation_mismatch",
      "Operation receipt scope does not match the authorized tool run.",
    );
  }
  const [owned] =
    await db`SELECT r.id FROM coding_runs r JOIN agent_tool_executions e ON e.run_id=r.id
    WHERE r.id=${o.id} AND r.organization_id=${o.organizationId} AND r.user_id=${o.userId}
      AND r.status='running' AND r.stop_requested_at IS NULL AND r.lease_version=${o.leaseVersion}
      AND ((${o.leaseOwner}::text IS NOT NULL AND r.lease_owner=${o.leaseOwner} AND r.lease_expires_at>clock_timestamp())
        OR (${o.leaseOwner}::text IS NULL AND r.lease_owner IS NULL AND r.persistent=false))
      AND e.id=${context.executionId} AND e.operation_key=${context.key} AND e.tool_name=${context.call.name}
      AND e.status IN ('running','uncertain') FOR SHARE OF r`;
  if (!owned)
    throw new RunRecoveryPause(
      "lease_lost",
      "Operation receipt cannot commit after run ownership is lost.",
    );
  await db`SELECT set_config('app.organization_id',${o.organizationId},true),set_config('app.user_id',${o.userId},true)`;
  return context;
}
