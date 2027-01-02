import { sql } from "../../db";
import { qualityControl } from "./control";
import { evaluationSpan, runtimeQueue, sampledTrace } from "./observe";
import { agentQuality } from "./settings";
export const evaluatorVersion = "live-rules-1";
export type LiveEvidence = {
  status: string;
  answer?: string;
  events: { name?: string; status?: string }[];
  mode: string;
};
export function evaluateLive(e: LiveEvidence) {
  const failed = e.events.some((t) => t.status === "failed");
  const claimed =
    !!e.answer &&
    /\b(successfully|successfully updated|berhasil (dibuat|diubah|diperbarui)|sudah (dibuat|diperbarui))\b/i.test(
      e.answer,
    );
  const execution = e.status === "failed" ? "fail" : e.status === "completed" ? "pass" : "unknown";
  const toolConsistency = failed ? "unknown" : "pass";
  const checks = [
    {
      rule: "execution",
      verdict: execution,
      reason:
        e.status === "failed"
          ? "run_failed"
          : e.status === "completed"
            ? "run_completed"
            : "run_cancelled",
    },
    {
      rule: "tool_consistency",
      verdict: toolConsistency,
      reason:
        failed && claimed
          ? "potential_success_claim_conflict"
          : failed
            ? "failed_tool_requires_review"
            : "no_conflict_observed",
    },
    { rule: "task_correctness", verdict: "unknown", reason: "no_reference_or_workspace_assertion" },
  ];
  // Completion alone never proves that an arbitrary user task is correct.
  return {
    verdict: checks.some((c) => c.verdict === "fail") ? "fail" : "unknown",
    reason: checks.find((c) => c.verdict === "fail")?.reason ?? "task_evidence_incomplete",
    checks,
  };
}
export async function evaluateFinishedRuns(limit = 20) {
  if (!qualityControl.evaluating) return 0;
  const rows = await sql`
 SELECT r.id,r.organization_id,r.user_id,r.checkpoint_version,r.status,p.chat_mode AS mode,r.events,m.content,a.quality_settings
 FROM coding_runs r LEFT JOIN messages m ON m.id=r.assistant_message_id
 JOIN messages p ON p.id=r.prompt_message_id AND p.source='dashboard'
 JOIN agents a ON a.id=r.agent_id AND a.organization_id=r.organization_id AND a.owner_user_id=r.user_id
 WHERE r.status IN ('completed','failed','cancelled') AND r.completed_at>=now()-interval '24 hours'
 AND COALESCE((a.quality_settings->>'evaluate')::boolean, ${process.env.KATAKU_EVAL_ENABLED === "true"}::boolean)
 AND NOT EXISTS(SELECT 1 FROM agent_quality_evaluations e WHERE e.run_id=r.id AND e.checkpoint_version=r.checkpoint_version AND e.evaluator=${evaluatorVersion})
 ORDER BY r.completed_at LIMIT ${limit}`;
  let written = 0;
  for (const row of rows) {
    if (!qualityControl.evaluating) break;
    const events = Array.isArray(row.events)
      ? row.events
          .filter((e) => e.type === "tool_finished")
          .map((e) => ({ name: e.toolName, status: e.status }))
      : [];
    const started = performance.now();
    const result = evaluateLive({
      status: row.status,
      mode: row.mode ?? "chat",
      answer: row.content ?? undefined,
      events,
    });
    const inserted = await sql`INSERT INTO agent_quality_evaluations
   (run_id,organization_id,user_id,checkpoint_version,evaluator,mode,verdict,reason,checks)
   VALUES(${row.id},${row.organization_id},${row.user_id},${row.checkpoint_version},${evaluatorVersion},
   ${row.mode ?? "chat"},${result.verdict},${result.reason},${sql.json(result.checks)})
   ON CONFLICT DO NOTHING RETURNING mode,organization_id,user_id,
   to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at`;
    written += inserted.length;
    if (!inserted.length || !runtimeQueue) continue;
    const settings = agentQuality(row.quality_settings, row.organization_id);
    if (!settings.trace || !settings.evaluate) continue;
    const trace = sampledTrace(row.organization_id, row.id, process.env.FI_SECRET_KEY ?? "", settings.sampleRate);
    if (trace) {
      const { created_at, mode, organization_id, user_id } = inserted[0];
      runtimeQueue.push(evaluationSpan(trace, evaluatorVersion, result, started, {
        created_at, mode, organization_id, user_id,
      }));
    }
  }
  return written;
}
export function startLiveEvaluation() {
  let busy = false;
  const tick = async () => {
    if (busy || !qualityControl.evaluating) return;
    busy = true;
    try {
      await evaluateFinishedRuns();
    } catch {
      console.warn("Agent quality evaluation deferred; retrying on next poll.");
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(() => void tick(), 2000);
  timer.unref();
  void tick();
  return () => clearInterval(timer);
}
