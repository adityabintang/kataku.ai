import { loadArtifactReferences } from "../artifacts";
import { getOwnedAgent } from "../auth";
import { sql } from "../db";
import { chatWithAgent, type ChatContinuation } from "../engine";
import { agentRuntimeConfig } from "./config";
import { RunRecoveryPause } from "./decisions";
import { parseRuntimeName } from "./runtime";
import type { PersistentRunHandler, WorkerResult } from "./worker";

/** Every entry point rebuilds current permissions, credentials and tools in the engine. */
export const handleLeasedRun: PersistentRunHandler = async (run, checkpoint, signal) => {
  if (!checkpoint)
    throw new RunRecoveryPause(
      "operation_uncertain",
      "No recoverable checkpoint exists for this run.",
    );
  if (parseRuntimeName(checkpoint.runtime ?? "legacy") !== run.runtime) {
    throw new RunRecoveryPause(
      "operation_mismatch",
      "Checkpoint runtime does not match its owning run.",
    );
  }
  const [prompt] = await sql`SELECT r.prompt_message_id,m.source FROM coding_runs r
    LEFT JOIN messages m ON m.id=r.prompt_message_id AND m.conversation_id=r.conversation_id
    WHERE r.id=${run.id} AND r.organization_id=${run.organizationId} AND r.user_id=${run.userId}`;
  const origin = checkpoint.telegramOrigin;
  if (prompt?.source === "telegram" && !origin)
    throw new RunRecoveryPause(
      "operation_uncertain",
      "Telegram pairing is missing from the saved run.",
    );
  let agent;
  let channelRole: "owner" | "member" = "owner";
  if (origin) {
    const [paired] = await sql`SELECT a.*,cu.role AS channel_role FROM agents a
      JOIN channels c ON c.agent_id=a.id AND c.organization_id=a.organization_id
      JOIN channel_users cu ON cu.channel_id=c.id
      WHERE a.id=${run.agentId} AND a.organization_id=${run.organizationId}
        AND c.type='telegram' AND c.id=${origin.channelId}
        AND cu.id=${origin.pairingId} AND cu.user_id=${run.userId} AND cu.status='allowed'`;
    if (paired && (paired.channel_role === "member" || paired.channel_role === "owner")) {
      channelRole = paired.channel_role;
      agent = paired;
    }
  } else {
    const [member] =
      await sql`SELECT 1 FROM organization_members WHERE organization_id=${run.organizationId} AND user_id=${run.userId}`;
    if (member) agent = await getOwnedAgent(run.userId, run.organizationId, run.agentId);
  }
  if (!agent)
    return {
      status: "failed",
      reason: "Run access is no longer authorized.",
      failureCode: "access_denied",
    };
  const mode = run.runtime === "openai-agents" ? checkpoint.mode : (checkpoint.mode ?? "agent");
  const resume: ChatContinuation = {
    messages: checkpoint.messages,
    remaining: agentRuntimeConfig.progressIntervalRounds,
    mode,
    reasoningEffort: checkpoint.reasoningEffort,
    model: checkpoint.model,
    documentBases: checkpoint.documentBases,
    outputRevisionIds: checkpoint.outputRevisionIds,
    workspaceId: checkpoint.workspaceId,
    runtime: run.runtime,
  };
  const references = await loadArtifactReferences(
    { orgId: run.organizationId, userId: run.userId },
    checkpoint.referenceRevisionIds ?? [],
  );
  const [queued] = await sql`SELECT payload->>'messageId' AS message_id FROM coding_run_events
    WHERE run_id=${run.id} AND organization_id=${run.organizationId} AND user_id=${run.userId}
      AND conversation_id=${run.conversationId} AND kind='queued' ORDER BY seq LIMIT 1`;
  if (signal.aborted)
    throw new RunRecoveryPause(
      "lease_lost",
      "Run ownership was lost while rebuilding execution context.",
    );
  await chatWithAgent({
    orgId: run.organizationId,
    userId: run.userId,
    agent,
    conversationId: run.conversationId,
    content: checkpoint.objective,
    source: origin ? "telegram" : "dashboard",
    channelRole,
    channelId: origin?.channelId,
    pairingId: origin?.pairingId,
    telegramChatId: origin?.chatId,
    mode,
    reasoningEffort: checkpoint.reasoningEffort,
    resume,
    checkpoint,
    existingRunId: run.id,
    runtime: run.runtime,
    skipUserMessage: true,
    replyTo: prompt?.prompt_message_id ?? queued?.message_id ?? undefined,
    references,
    signal,
    deferFailureToWorker: true,
    leaseManagedExternally: true,
    lease: { owner: run.leaseOwner, version: run.leaseVersion },
  });
  const [current] = await sql`SELECT status,completion_reason,failure_code,error,
    input_tokens,output_tokens,total_tokens,usage_estimated FROM coding_runs
    WHERE id=${run.id} AND organization_id=${run.organizationId} AND user_id=${run.userId}
      AND agent_id=${run.agentId} AND conversation_id=${run.conversationId}
      AND runtime=${run.runtime} AND lease_owner=${run.leaseOwner} AND lease_version=${run.leaseVersion}`;
  if (!current)
    throw new RunRecoveryPause("lease_lost", "Run ownership changed before finalization.");
  if (current.status === "running" && current.error) throw new Error(current.error);
  const statuses: WorkerResult["status"][] = [
    "completed",
    "failed",
    "paused",
    "waiting",
    "waiting_input",
    "cancelled",
  ];
  const status: WorkerResult["status"] = statuses.includes(current.status)
    ? current.status
    : "failed";
  return {
    status,
    reason: current.completion_reason ?? current.error ?? status,
    failureCode: current.failure_code ?? undefined,
    usage: {
      inputTokens: current.input_tokens == null ? undefined : Number(current.input_tokens),
      outputTokens: current.output_tokens == null ? undefined : Number(current.output_tokens),
      totalTokens: current.total_tokens == null ? undefined : Number(current.total_tokens),
      source: current.usage_estimated ? "estimated" : "provider",
    },
  };
};
