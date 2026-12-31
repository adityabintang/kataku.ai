import { decryptSecret, encryptSecret, sha256 } from "../crypto";
import { withTenant } from "../db";
import type { LLMMessage, LLMResult, ToolCall } from "../llm";
import {
  withOperationContext,
  type OperationReceipt,
  type ReconciledOperation,
} from "./operation-context";
import {
  canonicalArguments,
  ambiguousMutationResult,
  operationKey,
  RunRecoveryPause,
  type RunDecision,
  type RunDecisionStore,
  type RunOperationOwner,
  type ToolRecoveryState,
} from "./decisions";

/** One pending model decision per run, saved before any tool enters the dispatcher. */
export class PostgresRunDecisionStore implements RunDecisionStore {
  constructor(
    private readonly owner: RunOperationOwner,
    private readonly reconcile?: (
      call: ToolCall,
      receipts: OperationReceipt[],
    ) => Promise<ReconciledOperation | null>,
  ) {}

  private async owned<T>(work: (tx: any) => Promise<T>): Promise<T> {
    const o = this.owner;
    return withTenant(o.organizationId, o.userId, async (tx) => {
      const [owned] = await tx<any[]>`SELECT id FROM coding_runs
        WHERE id=${o.id} AND organization_id=${o.organizationId} AND user_id=${o.userId}
          AND agent_id=${o.agentId} AND conversation_id=${o.conversationId} AND runtime=${o.runtime}
          AND status='running' AND stop_requested_at IS NULL AND lease_version=${o.leaseVersion}
          AND ((${o.leaseOwner}::text IS NOT NULL AND lease_owner=${o.leaseOwner} AND lease_expires_at>clock_timestamp())
            OR (${o.leaseOwner}::text IS NULL AND lease_owner IS NULL AND persistent=false))
        FOR UPDATE`;
      if (!owned)
        throw new RunRecoveryPause(
          "lease_lost",
          "Run ownership was lost; no further tool may be dispatched.",
        );
      return work(tx);
    });
  }

  private decode(row: any): RunDecision {
    const data = JSON.parse(decryptSecret(row.encrypted_decision)) as {
      messages: LLMMessage[];
      result: LLMResult;
    };
    return { id: row.id, step: Number(row.step_number), ...data };
  }

  async loadPending(): Promise<RunDecision | null> {
    return this.owned(async (tx) => {
      const [row] = await tx`SELECT id,step_number,encrypted_decision FROM agent_run_decisions
        WHERE run_id=${this.owner.id} AND organization_id=${this.owner.organizationId} AND user_id=${this.owner.userId} AND status='pending'`;
      return row ? this.decode(row) : null;
    });
  }

  async save(result: LLMResult, messages: LLMMessage[]): Promise<RunDecision> {
    return this.owned(async (tx) => {
      const [pending] = await tx`SELECT id FROM agent_run_decisions
          WHERE run_id=${this.owner.id} AND organization_id=${this.owner.organizationId}
            AND user_id=${this.owner.userId} AND status='pending'`;
      if (pending)
        throw new RunRecoveryPause(
          "operation_uncertain",
          "A stored model decision must be recovered before requesting another decision.",
        );
      const [row] =
        await tx`INSERT INTO agent_run_decisions(organization_id,user_id,run_id,step_number,encrypted_decision)
        SELECT ${this.owner.organizationId},${this.owner.userId},${this.owner.id},COALESCE(max(step_number),0)+1,
          ${encryptSecret(JSON.stringify({ messages, result }))}
        FROM agent_run_decisions
        WHERE run_id=${this.owner.id} AND organization_id=${this.owner.organizationId}
          AND user_id=${this.owner.userId}
        RETURNING id,step_number,encrypted_decision`;
      return this.decode(row);
    });
  }

  async execute(
    decision: RunDecision,
    position: number,
    call: ToolCall,
    invoke: () => Promise<string>,
    capture?: () => ToolRecoveryState,
    phase?: "approval-preview",
  ) {
    const key = operationKey(this.owner.id, decision, position);
    const signature = sha256(canonicalArguments(call.arguments));
    const preview = phase === "approval-preview" && call.name === "apply_patch";
    const execution = await this.owned(async (tx) => {
      const [row] = await tx`SELECT id,step_number,encrypted_decision FROM agent_run_decisions
        WHERE id=${decision.id} AND run_id=${this.owner.id} AND status='pending'`;
      if (!row || Number(row.step_number) !== decision.step)
        throw new RunRecoveryPause(
          "operation_mismatch",
          "Tool decision identity does not match stored state.",
        );
      const expected = this.decode(row).result.toolCalls[position];
      if (
        !expected ||
        expected.name !== call.name ||
        canonicalArguments(expected.arguments) !== canonicalArguments(call.arguments)
      ) {
        throw new RunRecoveryPause(
          "operation_mismatch",
          "Tool name or arguments do not match the persisted model decision.",
        );
      }
      const [existing] =
        await tx`SELECT id,tool_name,arguments_hash,status,encrypted_result,error_code FROM agent_tool_executions
        WHERE run_id=${this.owner.id} AND organization_id=${this.owner.organizationId}
          AND user_id=${this.owner.userId} AND operation_key=${key}`;
      if (existing) {
        if (existing.tool_name !== call.name || existing.arguments_hash !== signature) {
          throw new RunRecoveryPause(
            "operation_mismatch",
            "Ledger tool name or argument hash does not match the stored operation.",
          );
        }
        // Only a fenced reservation, or a read-only preview without a committed
        // proposal, can re-enter dispatch. Never infer this from missing receipts alone.
        if (existing.status === "pending")
          return { id: Number(existing.id), created: true };
        if (preview && existing.error_code?.startsWith("patch_preview:") &&
            existing.error_code !== `patch_preview:${this.owner.leaseVersion}`) {
          const [reset] = await tx`UPDATE agent_tool_executions e SET status='pending',error_code=NULL
            WHERE e.id=${existing.id} AND e.status IN ('running','uncertain')
              AND NOT EXISTS (SELECT 1 FROM agent_operation_receipts WHERE execution_id=e.id)
            RETURNING id`;
          if (reset) return { id: Number(existing.id), created: true };
        }
        return {
          id: Number(existing.id),
          status: existing.status as string,
          encryptedResult: existing.encrypted_result as string | null,
          created: false,
        };
      }
      const [created] =
        await tx`INSERT INTO agent_tool_executions(organization_id,user_id,run_id,tool_call_id,operation_key,tool_name,arguments_hash,status,started_at,error_code)
        VALUES(${this.owner.organizationId},${this.owner.userId},${this.owner.id},${call.id},${key},${call.name},${signature},'pending',now(),NULL) RETURNING id`;
      return { id: Number(created.id), status: "running", encryptedResult: null, created: true };
    });
    if (!execution.created) {
      if (execution.status === "completed" && execution.encryptedResult) {
        const result: unknown = JSON.parse(decryptSecret(execution.encryptedResult));
        if (
          !result ||
          typeof result !== "object" ||
          !("output" in result) ||
          typeof result.output !== "string"
        )
          throw new RunRecoveryPause(
            "operation_mismatch",
            "Completed operation has an invalid saved result.",
          );
        return {
          ...(result as { output: string; recoveryState?: ToolRecoveryState }),
          replayed: true,
        };
      }
      if (this.reconcile) {
        const receipts = await this.owned(async (tx) => {
          const rows =
            await tx`SELECT kind,resource_id,encrypted_receipt FROM agent_operation_receipts
            WHERE run_id=${this.owner.id} AND organization_id=${this.owner.organizationId}
              AND user_id=${this.owner.userId} AND execution_id=${execution.id} ORDER BY id`;
          return rows.map((row: any) => ({
            kind: row.kind,
            resourceId: row.resource_id,
            data: JSON.parse(decryptSecret(row.encrypted_receipt)),
          })) as OperationReceipt[];
        });
        const reconciled = await withOperationContext(
          { owner: this.owner, key, executionId: execution.id, call },
          () => this.reconcile!(call, receipts),
        );
        if (reconciled) {
          await this.owned(async (tx) => {
            const [updated] =
              await tx`UPDATE agent_tool_executions SET status='completed',encrypted_result=${encryptSecret(JSON.stringify(reconciled))},completed_at=now(),error_code=NULL
              WHERE id=${execution.id} AND run_id=${this.owner.id}
                AND organization_id=${this.owner.organizationId} AND user_id=${this.owner.userId}
                AND status IN ('running','uncertain') RETURNING id`;
            if (!updated)
              throw new RunRecoveryPause(
                "operation_uncertain",
                "Reconciled result could not be committed.",
              );
          });
          return { ...reconciled, replayed: true };
        }
        if (call.name === "apply_patch" && receipts.length)
          await this.owned(async (tx) => {
            await tx`UPDATE agent_tool_executions SET error_code='patch_conflict'
              WHERE id=${execution.id} AND status IN ('running','uncertain')`;
          });
      }
      throw new RunRecoveryPause(
        "operation_uncertain",
        `Operation ${key} has no definitive completed result; reconciliation is required.`,
      );
    }
    // Check current ownership again after the reservation and immediately before dispatch.
    await this.owned(async (tx) => {
      const [claimed] = await tx`UPDATE agent_tool_executions
        SET status='running',error_code=${preview ? `patch_preview:${this.owner.leaseVersion}` : null}
        WHERE id=${execution.id} AND status='pending' RETURNING id`;
      if (!claimed) throw new RunRecoveryPause("operation_uncertain", "Operation already claimed.");
    });
    let output: string;
    try {
      output = await withOperationContext(
        { owner: this.owner, key, executionId: execution.id, call },
        invoke,
      );
      // The workspace preview cannot apply files. Let the model see a failed
      // preview through the normal cached tool result instead of pausing forever.
      if (!preview && ambiguousMutationResult(call, output)) {
        throw new RunRecoveryPause(
          "operation_uncertain",
          "Mutation returned an ambiguous transport result.",
        );
      }
    } catch {
      await this.owned(async (tx) => {
        await tx`UPDATE agent_tool_executions SET status='uncertain',error_code=COALESCE(error_code,'tool_exception')
        WHERE id=${execution.id} AND run_id=${this.owner.id}
          AND organization_id=${this.owner.organizationId} AND user_id=${this.owner.userId}`;
      });
      throw new RunRecoveryPause(
        "operation_uncertain",
        `Operation ${key} threw without a definitive result; inspect its effect before resuming.`,
      );
    }
    const recoveryState = capture?.();
    await this.owned(async (tx) => {
      const [updated] =
        await tx`UPDATE agent_tool_executions SET status='completed',error_code=NULL,encrypted_result=${encryptSecret(JSON.stringify({ output, recoveryState }))},completed_at=now()
        WHERE id=${execution.id} AND run_id=${this.owner.id}
          AND organization_id=${this.owner.organizationId} AND user_id=${this.owner.userId}
          AND status='running' RETURNING id`;
      if (!updated)
        throw new RunRecoveryPause(
          "operation_uncertain",
          "Operation result could not be committed to its running ledger entry.",
        );
    });
    return { output, replayed: false, recoveryState };
  }

  async complete(decision: RunDecision): Promise<void> {
    await this.owned(async (tx) => {
      const [row] =
        await tx`SELECT id,step_number,encrypted_decision,status FROM agent_run_decisions
          WHERE id=${decision.id} AND run_id=${this.owner.id}
            AND organization_id=${this.owner.organizationId} AND user_id=${this.owner.userId}`;
      if (!row || Number(row.step_number) !== decision.step)
        throw new RunRecoveryPause(
          "operation_mismatch",
          "Cannot complete an unknown model decision.",
        );
      if (row.status === "completed") return;
      const stored = this.decode(row);
      for (const [position, call] of stored.result.toolCalls.entries()) {
        const [execution] =
          await tx`SELECT status,tool_name,arguments_hash FROM agent_tool_executions
          WHERE run_id=${this.owner.id} AND organization_id=${this.owner.organizationId}
            AND user_id=${this.owner.userId}
            AND operation_key=${operationKey(this.owner.id, stored, position)}`;
        if (
          execution?.status !== "completed" ||
          execution.tool_name !== call.name ||
          execution.arguments_hash !== sha256(canonicalArguments(call.arguments))
        ) {
          throw new RunRecoveryPause(
            "operation_uncertain",
            "All stored tool calls must have matching completed results before advancing the model.",
          );
        }
      }
      await tx`UPDATE agent_run_decisions SET status='completed',completed_at=now()
        WHERE id=${decision.id} AND run_id=${this.owner.id}
          AND organization_id=${this.owner.organizationId} AND user_id=${this.owner.userId}`;
    });
  }
}
