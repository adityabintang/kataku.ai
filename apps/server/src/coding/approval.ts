import { getOwnedAgent } from "../auth";
import { loadArtifactReferences } from "../artifacts";
import { resumeRun, renewLease, finishRun } from "../agent-runtime/queue";
import { randomUUID } from "node:crypto";
import { agentRuntimeConfig } from "../agent-runtime/config";
import { inlineAgentWorker } from "../agent-runtime/inline";
import { ambiguousMutationResult } from "../agent-runtime/decisions";
import { sql, withTenant } from "../db";
import { chatWithAgent, type ChatContinuation } from "../engine";
import { decryptSecret } from "../crypto";
import type { Contents, describeChanges } from "./changes";
import { schedulePreview } from "./chat-preview";
import { terminal } from "./live";
import { getCodingRuntime } from "./runtime";
import { isManagedApproval, managedApproval } from "./approval-scope";
import { runApprovedShellCommand, validateShellCommand } from "../shell-tool";
import {
  approvalSnapshot,
  finalizeApprovalResult,
  recoverApprovalResults,
  saveApprovalResult,
} from "./approval-results";
import type { ProjectScope } from "./projects";
import {
  approvalExecutionLease,
  assertApprovalExecution,
  markApprovalExecutionUncertain,
  recoverExpiredApprovalExecutions,
  renewApprovalExecution,
  resetApprovalAfterConflict,
  uncertainApprovalMessage,
} from "./approval-execution";

const active = new Map<string, AbortController>();
export async function stopApproval(id: string, scope: { orgId: string; userId: string }) {
  const changed = await withTenant(scope.orgId, scope.userId, async (db) => {
    const [row] =
      await db`UPDATE shell_approvals SET execution_stop_requested_at=COALESCE(execution_stop_requested_at,now())
      WHERE id=${id} AND organization_id=${scope.orgId} AND user_id=${scope.userId} AND ${managedApproval(db)} AND status='approved' RETURNING id`;
    return Boolean(row);
  });
  if (changed) active.get(id)?.abort("approval_stop");
  return changed;
}

export async function decideCoding(a: any, approve: boolean) {
  if (!isManagedApproval(a)) return "Jenis persetujuan tidak didukung pada run ini.";
  const scope = {
    orgId: a.organization_id,
    userId: a.user_id,
    conversationId: a.conversation_id,
    runId: a.run_id,
  };
  const executionOwner = approve ? randomUUID() : null;
  const executionLeaseMs = Math.max(5_000, agentRuntimeConfig.leaseMs);
  const claimed = await withTenant(scope.orgId, scope.userId, async (db) => {
    await db`SELECT pg_advisory_xact_lock(hashtextextended(${scope.conversationId},0))`;
    const [conversation] = await db`SELECT id FROM conversations WHERE id=${scope.conversationId}
      AND organization_id=${scope.orgId} AND user_id=${scope.userId} FOR UPDATE`;
    if (!conversation) return undefined;
    const [authorized] = await db`SELECT a.id FROM agents a JOIN organization_members m
      ON m.organization_id=a.organization_id AND m.user_id=${scope.userId}
      WHERE a.id=${a.agent_id} AND a.organization_id=${scope.orgId} AND a.owner_user_id=${scope.userId}
        AND (${a.kind === "shell"} OR a.model_config->'codingTools'='true'::jsonb) FOR SHARE OF a`;
    if (approve && !authorized) return undefined;
    if (a.run_id) {
      const [run] = await db`SELECT id FROM coding_runs WHERE id=${a.run_id}
        AND organization_id=${scope.orgId} AND user_id=${scope.userId} AND conversation_id=${scope.conversationId}
        AND agent_id=${a.agent_id} AND status='waiting'
        AND lease_owner IS NULL AND stop_requested_at IS NULL FOR UPDATE`;
      if (!run) return undefined;
    }
    const [row] =
      await db`UPDATE shell_approvals SET status=${approve ? "approved" : "rejected"},decided_at=now(),execution_uncertain=${approve},
        execution_owner=${executionOwner},execution_version=execution_version+1,execution_stop_requested_at=NULL,
        execution_expires_at=CASE WHEN ${approve} THEN clock_timestamp()+${executionLeaseMs} * interval '1 millisecond' ELSE NULL END
    WHERE id=${a.id} AND organization_id=${a.organization_id} AND user_id=${a.user_id}
      AND conversation_id=${scope.conversationId} AND agent_id=${a.agent_id} AND ${managedApproval(db)} AND kind=${a.kind}
      AND command=${a.command} AND cwd=${a.cwd}
      AND tool_call_id IS NOT DISTINCT FROM ${a.tool_call_id ?? null}
      AND run_id IS NOT DISTINCT FROM ${a.run_id ?? null}::uuid AND workspace_id IS NOT DISTINCT FROM ${a.workspace_id ?? null}::text
      AND tool_name=${a.tool_name} AND tool_args=${db.json(JSON.parse(JSON.stringify(a.tool_args)))}
      AND base_version IS NOT DISTINCT FROM ${a.base_version} AND status='pending' AND execution_uncertain=false AND expires_at>clock_timestamp() RETURNING *`;
    if (row && !approve) await saveApprovalResult(db, row, approvalSnapshot(row, null));
    return row;
  });
  if (!claimed) return "Persetujuan sedang diproses atau sudah diputuskan.";
  a = claimed;
  const ctx = { ...scope, agentId: a.agent_id };
  if (approve) {
    const lease = approvalExecutionLease(a);
    const log = terminal({ ...scope, approvalExecution: lease }, a.tool_call_id ?? a.id);
    const controller = new AbortController();
    active.set(a.id, controller);
    let renewing = false;
    const heartbeat = setInterval(
      async () => {
        if (renewing) return;
        renewing = true;
        try {
          if (!(await renewApprovalExecution(lease, executionLeaseMs).catch(() => false)))
            controller.abort("approval_lease_lost");
        } finally {
          renewing = false;
        }
      },
      Math.max(250, Math.min(agentRuntimeConfig.heartbeatMs, Math.floor(executionLeaseMs / 3))),
    );
    heartbeat.unref?.();
    let definitive = false;
    try {
      let patch: ReturnType<typeof describeChanges> | undefined;
      let appliedFiles: Contents[] = [];
      let stale = false;
      let result: import("./types").ToolExecutionResult;
      try {
        await assertApprovalExecution(lease);
        controller.signal.throwIfAborted();
        let parsed: unknown;
        if (a.kind === "shell") {
          const validated = validateShellCommand(a.tool_args?.command);
          if (!validated.ok || validated.command !== a.command) {
            parsed = {
              ok: false,
              error: {
                code: "command_denied",
                message: "Perintah tidak cocok dengan persetujuan yang ditinjau.",
              },
            };
          } else {
            parsed = await runApprovedShellCommand(a.command, {
              cwd: a.cwd,
              signal: controller.signal,
            });
          }
        } else
          parsed = JSON.parse(
            await getCodingRuntime().runApproved(
              a.tool_name,
              a.tool_args,
              {
                ...ctx,
                live: {
                  log: (kind, text) => {
                    if (!controller.signal.aborted) log.chunk(kind, text);
                  },
                  baseVersion: a.base_version,
                  patchResult: (value, conflict) => {
                    stale = Boolean(conflict);
                    patch = value;
                  },
                  appliedFiles: (files) => {
                    appliedFiles = files;
                  },
                },
              },
              controller.signal,
              a.workspace_id,
            ),
          );
        if (
          !parsed ||
          typeof parsed !== "object" ||
          Array.isArray(parsed) ||
          !("ok" in parsed) ||
          typeof parsed.ok !== "boolean"
        ) {
          throw new Error("Invalid approval execution result");
        }
        result = parsed as import("./types").ToolExecutionResult;
        if (a.kind === "shell") {
          if (result.stdout) log.chunk("stdout", result.stdout + "\n");
          if (result.stderr) log.chunk("stderr", result.stderr + "\n");
        }
      } catch {
        result = {
          ok: false,
          error: {
            code: "backend_error",
            message: "Hasil eksekusi persetujuan tidak dapat dipastikan.",
          },
        };
      } finally {
        await log.flush();
      }
      if (ambiguousMutationResult({ name: a.tool_name }, JSON.stringify(result))) {
        await markApprovalExecutionUncertain(lease);
        return uncertainApprovalMessage;
      }
      if (
        patch &&
        !result.ok &&
        patch.version !== a.base_version &&
        result.error?.code === "patch_conflict" &&
        stale
      ) {
        if (!(await resetApprovalAfterConflict(lease, patch))) {
          await markApprovalExecutionUncertain(lease);
          return uncertainApprovalMessage;
        }
        return result.error.message;
      }
      const saved = await withTenant(scope.orgId, scope.userId, (db) =>
        saveApprovalResult(db, a, approvalSnapshot(a, result, patch, appliedFiles)),
      );
      definitive = true;
      clearInterval(heartbeat);
      await finalizeApprovalResult(scope, a.id);
      if (
        result.ok &&
        a.tool_name === "apply_patch" &&
        a.workspace_id &&
        !saved.execution_stop_requested_at
      )
        schedulePreview(scope, a.workspace_id);
    } catch (error) {
      if (definitive) throw error;
      await markApprovalExecutionUncertain(lease).catch(() => undefined);
      return uncertainApprovalMessage;
    } finally {
      clearInterval(heartbeat);
      if (active.get(a.id) === controller) active.delete(a.id);
    }
  } else {
    await finalizeApprovalResult(scope, a.id);
  }
  if (a.run_id) await continueReadyInlineApproval(scope, a.run_id);
}

/** A finalized inline handoff stays durable in its checkpoint until resume claims it. */
export async function continueReadyInlineApproval(scope: ProjectScope, runId: string) {
  const [ready] = await sql`SELECT lease_version,continuation FROM coding_runs WHERE id=${runId}
    AND organization_id=${scope.orgId} AND user_id=${scope.userId} AND conversation_id=${scope.conversationId}
    AND persistent=false AND status='paused' AND completion_reason='approval_ready'`;
  if (!ready) return;
  const resumed = await resumeRun({
    organizationId: scope.orgId,
    userId: scope.userId,
    runId,
    inlineLease: {
      owner: `inline-approval-${randomUUID()}`,
      milliseconds: agentRuntimeConfig.leaseMs,
    },
  });
  if (!resumed || resumed.status !== "running") return;
  if (!resumed.lease) return;
  const lease = resumed.lease;
  if (lease.runtime === "openai-agents") {
    await inlineAgentWorker.runClaimed(lease);
    return;
  }
  const controller = new AbortController();
  const heartbeat = setInterval(async () => {
    if (!(await renewLease(lease, agentRuntimeConfig.leaseMs).catch(() => false)))
      controller.abort("lease_lost");
  }, agentRuntimeConfig.heartbeatMs);
  heartbeat.unref?.();
  try {
    const agent = await getOwnedAgent(scope.userId, scope.orgId, resumed.agentId);
    if (!agent) throw new Error("Agent tidak ditemukan.");
    const previous = ready.continuation?.encrypted
      ? (JSON.parse(decryptSecret(ready.continuation.encrypted)) as ChatContinuation)
      : undefined;
    await chatWithAgent({
      ...scope,
      agent,
      content: "",
      source: "dashboard",
      existingRunId: runId,
      skipUserMessage: true,
      signal: controller.signal,
      lease: { owner: lease.leaseOwner, version: lease.leaseVersion },
      leaseManagedExternally: true,
      references: await loadArtifactReferences(scope, resumed.state.referenceRevisionIds ?? []),
      resume: {
        messages: resumed.state.messages,
        remaining: previous?.remaining ?? agentRuntimeConfig.progressIntervalRounds,
        mode: resumed.state.mode,
        model: resumed.state.model,
        reasoningEffort: resumed.state.reasoningEffort,
        documentBases: resumed.state.documentBases,
        outputRevisionIds: resumed.state.outputRevisionIds,
        workspaceId: resumed.state.workspaceId,
        runtime: resumed.state.runtime ?? "legacy",
      },
    });
  } catch {
    // Preserve the owning checkpoint; never reset an uncertain tool or approval.
  } finally {
    clearInterval(heartbeat);
    const [current] =
      await sql`SELECT status,completion_reason,stop_requested_at FROM coding_runs WHERE id=${runId}
      AND organization_id=${scope.orgId} AND user_id=${scope.userId}
      AND conversation_id=${scope.conversationId}
      AND lease_owner=${lease.leaseOwner} AND lease_version=${lease.leaseVersion}`;
    if (current) {
      const status = current.stop_requested_at
        ? "cancelled"
        : ["completed", "failed", "paused", "waiting", "waiting_input", "cancelled"].includes(
              current.status,
            )
          ? current.status
          : "paused";
      await finishRun({
        run: lease,
        status,
        reason: current.stop_requested_at
          ? "user_stop"
          : (current.completion_reason ?? "approval_resume_failed"),
      });
    }
  }
}

/** Expired inline attempts cannot write again; a new process can safely recover their checkpoint. */
export async function recoverExpiredInlineApprovals(scope: ProjectScope) {
  await withTenant(scope.orgId, scope.userId, async (db) => {
    await db`SELECT pg_advisory_xact_lock(hashtextextended(${scope.conversationId},0))`;
    const rows = await db`UPDATE coding_runs SET
      status=CASE WHEN status='running' THEN CASE WHEN stop_requested_at IS NULL THEN 'paused' ELSE 'cancelled' END ELSE status END,
      completion_reason=CASE WHEN status='running' THEN CASE WHEN stop_requested_at IS NULL THEN 'approval_ready' ELSE 'user_stop' END ELSE completion_reason END,
      lease_owner=NULL,lease_expires_at=NULL,lease_version=lease_version+1,updated_at=now()
      WHERE organization_id=${scope.orgId} AND user_id=${scope.userId} AND conversation_id=${scope.conversationId}
        AND persistent=false AND lease_owner LIKE 'inline-approval-%' AND lease_expires_at<clock_timestamp()
      RETURNING id,status`;
    for (const row of rows)
      await db`INSERT INTO coding_run_events(conversation_id,organization_id,user_id,run_id,kind,payload)
      VALUES(${scope.conversationId},${scope.orgId},${scope.userId},${row.id},${"run." + row.status},${db.json({ source: "expired_inline_approval" })})`;
  });
}

export async function recoverConversationApprovals(scope: ProjectScope) {
  await recoverExpiredApprovalExecutions(scope);
  await recoverExpiredInlineApprovals(scope);
  await recoverApprovalResults(scope);
  const ready =
    await sql`SELECT id FROM coding_runs WHERE organization_id=${scope.orgId} AND user_id=${scope.userId}
    AND conversation_id=${scope.conversationId} AND persistent=false AND status='paused' AND completion_reason='approval_ready'`;
  for (const run of ready)
    void continueReadyInlineApproval(scope, run.id).catch(() =>
      console.warn("Approval continuation recovery failed"),
    );
}
