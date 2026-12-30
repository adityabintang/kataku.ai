import { loadArtifactReferences } from "../artifacts";
import { sql } from "../db";
import { chatWithAgent, type ChatContinuation } from "../engine";
import { agentRuntimeConfig } from "./config";
import { PersistentAgentWorker } from "./worker";

if (!agentRuntimeConfig.enabled) {
  console.error("Persistent agent worker is disabled. Set AGENT_PERSISTENT_ENABLED=true.");
  process.exit(1);
}

export const worker = new PersistentAgentWorker(async (run, checkpoint, signal) => {
  const rows = await sql<any[]>`
    SELECT agent.*, coding.status
    FROM coding_runs coding
    JOIN agents agent ON agent.id=coding.agent_id
    WHERE coding.id=${run.id}
      AND coding.organization_id=${run.organizationId}
      AND coding.user_id=${run.userId}
    LIMIT 1`;
  const agent = rows[0];
  if (!agent) return { status: "failed", reason: "Run atau agent tidak ditemukan." };

  // Older checkpoints came from the Agent-only queue.
  const mode = checkpoint?.mode ?? "agent";
  const resume: ChatContinuation | undefined = checkpoint?.messages.length
    ? {
        messages: checkpoint.messages,
        remaining: agentRuntimeConfig.progressIntervalRounds,
        mode,
        reasoningEffort: checkpoint.reasoningEffort,
        model: checkpoint.model,
      }
    : undefined;

  const references = checkpoint?.referenceRevisionIds?.length
    ? await loadArtifactReferences(
        { orgId: run.organizationId, userId: run.userId },
        checkpoint.referenceRevisionIds,
      )
    : [];

  const [queued] = await sql<any[]>`
    SELECT payload->>'messageId' AS message_id FROM coding_run_events
    WHERE run_id=${run.id} AND kind='queued' ORDER BY seq LIMIT 1`;

  await chatWithAgent({
    orgId: run.organizationId,
    userId: run.userId,
    agent,
    content: checkpoint?.objective ?? "Lanjutkan pekerjaan sampai selesai.",
    source: "dashboard",
    channelRole: "owner",
    conversationId: run.conversationId,
    mode,
    reasoningEffort: checkpoint?.reasoningEffort,
    resume,
    existingRunId: run.id,
    skipUserMessage: true,
    replyTo: queued?.message_id ?? undefined,
    references,
    signal,
    deferFailureToWorker: true,
    lease: { owner: run.leaseOwner, version: run.leaseVersion },
  });

  const statuses = await sql<any[]>`
    SELECT status, completion_reason, failure_code, error,
           input_tokens, output_tokens, total_tokens, usage_estimated
    FROM coding_runs
    WHERE id=${run.id}`;
  const current = statuses[0];
  if (current?.status === "running" && current.error) throw new Error(current.error);
  const status = ["completed", "failed", "paused", "waiting", "waiting_input", "cancelled"].includes(current?.status)
    ? current.status
    : signal.aborted
      ? "cancelled"
      : "failed";
  return {
    status,
    reason: current?.completion_reason ?? current?.error ?? (status === "completed" ? "final_answer" : status),
    failureCode: current?.failure_code ?? undefined,
    usage: {
      inputTokens: current?.input_tokens == null ? undefined : Number(current.input_tokens),
      outputTokens: current?.output_tokens == null ? undefined : Number(current.output_tokens),
      totalTokens: current?.total_tokens == null ? undefined : Number(current.total_tokens),
      source: current?.usage_estimated ? "estimated" : "provider",
    },
  };
});

worker.start();
console.log(`Persistent agent worker started: ${worker.id}`);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, async () => {
    worker.stop();
    await sql.end();
    process.exit(0);
  });
}
