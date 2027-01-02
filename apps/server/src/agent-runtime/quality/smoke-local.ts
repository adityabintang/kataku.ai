import assert from "node:assert/strict";
import { sql } from "../../db";
import { config } from "../../config";
import { registry } from "../../llm";
import { startLiveEvaluation } from "./live-eval";
const org = "a5e4ad8a-8166-463b-9c05-4516380eee7d";
assert.ok(process.argv.includes("--run"), "Pass --run for local database integration");
assert.ok(["localhost", "127.0.0.1"].includes(new URL(config.databaseUrl).hostname));
const previous = { mode: process.env.KATAKU_PROTECT_MODE, rules: process.env.KATAKU_PROTECT_RULES };
const previousEval = process.env.KATAKU_EVAL_ENABLED;
process.env.KATAKU_EVAL_ENABLED = "true";
const stopEvaluation = startLiveEvaluation();
let requests = 0;
registry.register("custom", {
  async chat() {
    requests++;
    return { content: "AQ local verification complete.", toolCalls: [] };
  },
});
try {
  const [agent] =
    await sql`SELECT a.* FROM agents a JOIN organizations o ON a.organization_id=o.id WHERE o.id=${org} AND o.name='SDK Pilot' AND a.name='SDK Pilot Agent'`;
  assert.ok(agent, "Expected local synthetic pilot");
  const { chatWithAgent } = await import("../../engine");
  for (const mode of ["off", "monitor", "enforce"]) {
    process.env.KATAKU_PROTECT_MODE = mode;
    process.env.KATAKU_PROTECT_RULES = "synthetic-secret,synthetic-output";
    const before = requests;
    let conversation: string | undefined;
    try {
      const result = await chatWithAgent({
        orgId: org,
        userId: agent.owner_user_id,
        agent,
        source: "dashboard",
        channelRole: "owner",
        forceNew: true,
        mode: "plan",
        runtime: "openai-agents",
        content: "AQ local " + crypto.randomUUID() + " FI_DUMMY_7391",
        signal: AbortSignal.timeout(20000),
      });
      conversation = result.conversation.id;
    } catch (error) {
      if (mode !== "enforce") throw error;
    }
    assert.equal(requests - before, mode === "enforce" ? 0 : 1);
    if (conversation) {
      const assistant =
        await sql`SELECT content FROM messages WHERE conversation_id=${conversation} AND role='assistant'`;
      assert.ok(assistant.every((row) => !row.content.includes("FI_DUMMY_7391")));
      const [run] =
        await sql`SELECT id,status,checkpoint_version FROM coding_runs WHERE conversation_id=${conversation} ORDER BY created_at DESC LIMIT 1`;
      let evaluation;
      for (let attempt = 0; attempt < 50; attempt++) {
        [evaluation] =
          await sql`SELECT verdict FROM agent_quality_evaluations WHERE run_id=${run.id}`;
        if (evaluation) break;
        await Bun.sleep(100);
      }
      assert.ok(evaluation, "Dashboard run should be evaluated automatically");
      const [unchanged] =
        await sql`SELECT status,checkpoint_version FROM coding_runs WHERE id=${run.id}`;
      assert.equal(unchanged.status, run.status);
      assert.equal(unchanged.checkpoint_version, run.checkpoint_version);
      console.log(JSON.stringify({ runId: run.id, automaticEvaluation: evaluation.verdict }));
    }
    console.log(
      JSON.stringify({ mode, modelRequests: requests - before, conversation, checked: true }),
    );
  }
} finally {
  stopEvaluation();
  if (previousEval === undefined) delete process.env.KATAKU_EVAL_ENABLED;
  else process.env.KATAKU_EVAL_ENABLED = previousEval;
  if (previous.mode === undefined) delete process.env.KATAKU_PROTECT_MODE;
  else process.env.KATAKU_PROTECT_MODE = previous.mode;
  if (previous.rules === undefined) delete process.env.KATAKU_PROTECT_RULES;
  else process.env.KATAKU_PROTECT_RULES = previous.rules;
  await sql.end();
}
