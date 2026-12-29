import { getOwnedAgent } from "../auth";
import { summarizeToolOutput } from "./agent-run";
import { publishSourceArtifacts } from "../artifact-tools";
import { type ChatMode, linkMessageArtifacts } from "../artifacts";
import { agentRuntimeConfig } from "../agent-runtime/config";
import type { AgentCheckpointState } from "../agent-runtime/types";
import { decryptSecret, encryptSecret } from "../crypto";
import { sql, withTenant } from "../db";
import { chatWithAgent, type ChatContinuation } from "../engine";
import type { ReasoningEffort } from "../llm";
import type { Contents, describeChanges } from "./changes";
import { schedulePreview } from "./chat-preview";
import { publish, saveChanges, terminal } from "./live";
import { getCodingRuntime } from "./runtime";
import { sanitizeOutput } from "./workspace";

const active = new Map<string, AbortController>();
export function stopApproval(id: string) {
  active.get(id)?.abort();
}

export async function decideCoding(a: any, approve: boolean) {
  const scope = {
    orgId: a.organization_id,
    userId: a.user_id,
    conversationId: a.conversation_id,
    runId: a.run_id,
  };
  const ctx = { ...scope, agentId: a.agent_id };
  const [claimed] =
    await sql`UPDATE shell_approvals SET status=${approve ? "approved" : "rejected"},decided_at=now()
    WHERE id=${a.id} AND base_version IS NOT DISTINCT FROM ${a.base_version} AND status='pending' AND expires_at>now() AND NOT EXISTS(
      SELECT 1 FROM coding_runs WHERE id=${a.run_id} AND status IN ('running','cancelled')
    ) RETURNING id`;
  if (!claimed) return "Persetujuan sedang diproses atau sudah diputuskan.";
  const [turn] = a.run_id ? await sql<{ chat_mode: ChatMode | null; reasoning_effort: ReasoningEffort | null }[]>`
    SELECT m.chat_mode,m.reasoning_effort FROM coding_runs r
    JOIN messages m ON m.id=r.assistant_message_id WHERE r.id=${a.run_id}` : [];
  const outputs = new Map<string, string>();
  let executed: ReturnType<typeof summarizeToolOutput> = {};
  if (approve) {
    const log = terminal(scope, a.tool_call_id ?? a.id);
    const controller = new AbortController();
    active.set(a.id, controller);
    let patch: ReturnType<typeof describeChanges> | undefined;
    let appliedFiles: Contents[] = [];
    let stale=false;
    let result:import('./types').ToolExecutionResult;
    try {
      result = JSON.parse(
        await getCodingRuntime().runApproved(
          a.tool_name,
          a.tool_args,
          {
            ...ctx,
            live: {
              log: log.chunk,
              baseVersion: a.base_version,
              patchResult: (value, conflict) => {
                stale=Boolean(conflict);
                patch = value;
              },
              appliedFiles: (files) => { appliedFiles = files; },
            },
          },
          controller.signal,
          a.workspace_id,
        ),
      );
    } catch {
      result = { ok: false, error: { code:"backend_error", message: "Eksekusi Daytona gagal." } };
    } finally {
      active.delete(a.id);
      await log.flush();
    }
    if (
      patch &&
      !result.ok &&
      patch.version !== a.base_version &&
      result.error?.code === "patch_conflict" &&
      stale
    ) {
      await saveChanges(scope, patch.changes, a.id, "proposed");
      await sql`UPDATE shell_approvals SET status='pending',decided_at=NULL,base_version=${patch.version} WHERE id=${a.id}`;
      return result.error.message;
    }
    executed = summarizeToolOutput(JSON.stringify(result));
    const output = sanitizeOutput(
      result.stdout || JSON.stringify(result.data ?? result.error ?? {}),
    ).text;
    await sql`UPDATE shell_approvals SET status=${result.ok ? "executed" : "failed"},result=${output},
      error=${result.ok ? null : sanitizeOutput(result.error?.message ?? output).text},executed_at=now() WHERE id=${a.id}`;
    if (patch) await saveChanges(scope, patch.changes, a.id, "applied");
    if (result.ok && turn?.chat_mode === "agent" && a.workspace_id) {
      await publishSourceArtifacts(scope, `workspace:${a.workspace_id}`, appliedFiles, outputs);
    }
    if (result.exitCode != null)
      await publish(scope, "command.exit", {
        task: a.tool_call_id ?? a.id,
        exitCode: result.exitCode,
      });
    if (result.ok && a.tool_name === "apply_patch" && a.workspace_id)
      schedulePreview(scope, a.workspace_id);
  }
  const [after] = await sql`SELECT * FROM shell_approvals WHERE id=${a.id}`;
  if (!after) return;
  const summary =
    after.status === "executed"
      ? a.tool_name === "apply_patch"
        ? `Perubahan tersimpan. ${a.command}`
        : a.tool_name === "command_run"
          ? "Perintah selesai. Lihat hasilnya di terminal."
          : "Operasi selesai."
      : after.error || "Operasi ditolak.";
  await withTenant(scope.orgId, scope.userId, async (db) => {
    const [message] = await db<{ id: string }[]>`
      INSERT INTO messages(conversation_id,role,content,source,chat_mode,reasoning_effort)
      VALUES(${a.conversation_id},'assistant',${summary},'dashboard',${turn?.chat_mode ?? null},${turn?.reasoning_effort ?? null}) RETURNING id`;
    await linkMessageArtifacts(db, scope, message.id, "output", [...outputs.values()]);
  });
  await sql`UPDATE conversations SET updated_at=now() WHERE id=${a.conversation_id}`;
  if (!a.run_id) return;
  const state = after.status === "executed" ? "done" : after.status;
  await sql`UPDATE coding_runs SET events=events || ${sql.json([{ ...executed, type: "tool_finished", toolCallId: a.tool_call_id, toolName: a.tool_name, status: state, ...(after.error ? { error: after.error } : {}), at: new Date().toISOString() }])}::jsonb
    WHERE id=${a.run_id}`;
  const [run] = await sql`UPDATE coding_runs SET status=CASE
    WHEN EXISTS(SELECT 1 FROM shell_approvals WHERE run_id=${a.run_id} AND status='failed') THEN 'failed'
    WHEN EXISTS(SELECT 1 FROM shell_approvals WHERE run_id=${a.run_id} AND status IN ('rejected','expired')) THEN 'cancelled'
    ELSE 'completed' END,completed_at=now(),updated_at=now()
    WHERE id=${a.run_id} AND status='waiting' AND NOT EXISTS(
      SELECT 1 FROM shell_approvals WHERE run_id=${a.run_id} AND status IN ('pending','approved')
    ) RETURNING continuation,status`;
  if (!run?.continuation) return;
  const decisions =
    await sql`SELECT tool_call_id,status,result,error FROM shell_approvals WHERE run_id=${a.run_id}`;
  await sql`UPDATE coding_runs SET continuation=NULL WHERE id=${a.run_id}`;
  await publish(scope, "run." + run.status);
  if (decisions.some((d) => d.status !== "executed")) return;
  const resume = JSON.parse(decryptSecret(run.continuation.encrypted)) as ChatContinuation;
  if (resume.remaining <= 0) return;
  for (const decision of decisions) {
    const msg = [...resume.messages]
      .reverse()
      .find((m) => m.role === "tool" && m.toolCallId === decision.tool_call_id);
    if (msg) msg.content = JSON.stringify({ ok: true, result: decision.result });
  }
  if (agentRuntimeConfig.enabled) {
    const checkpoints = await sql<any[]>`
      SELECT encrypted_state, project_revision
      FROM agent_checkpoints
      WHERE run_id=${a.run_id}
      ORDER BY version DESC
      LIMIT 1`;
    if (!checkpoints[0]) return;
    const checkpoint = JSON.parse(decryptSecret(checkpoints[0].encrypted_state)) as AgentCheckpointState;
    checkpoint.messages = resume.messages;
    await sql.begin(async (tx) => {
      const runs = await tx<any[]>`
        UPDATE coding_runs
        SET status='queued', completed_at=NULL, completion_reason=NULL,
            checkpoint_version=checkpoint_version + 1, updated_at=now()
        WHERE id=${a.run_id}
        RETURNING checkpoint_version, organization_id, user_id, conversation_id`;
      if (!runs[0]) return;
      await tx`
        INSERT INTO agent_checkpoints (
          organization_id, user_id, run_id, version, encrypted_state, project_revision
        ) VALUES (
          ${runs[0].organization_id}, ${runs[0].user_id}, ${a.run_id},
          ${runs[0].checkpoint_version}, ${encryptSecret(JSON.stringify(checkpoint))},
          ${checkpoints[0].project_revision}
        )`;
      await tx`
        INSERT INTO coding_run_events (
          conversation_id, organization_id, user_id, run_id, kind, payload
        ) VALUES (
          ${runs[0].conversation_id}, ${runs[0].organization_id}, ${runs[0].user_id},
          ${a.run_id}, 'run.resumed', ${tx.json({ source: "approval" })}
        )`;
    });
    return;
  }
  const agent = await getOwnedAgent(a.user_id, a.organization_id, a.agent_id);
  if (agent?.model_config?.codingTools)
    await chatWithAgent({ ...scope, agent, content: "", resume, source: "dashboard" });
}
