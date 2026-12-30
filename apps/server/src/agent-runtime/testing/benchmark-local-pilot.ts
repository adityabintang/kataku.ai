/** Paired real engine/provider benchmark; writes only synthetic local pilot artifacts. */
import assert from "node:assert/strict";
import { sql } from "../../db";
import { config } from "../../config";
import { agentRuntimeConfig } from "../config";
import type { AgentRuntimeName } from "../runtime";
import { registry } from "../../llm";

const orgId = "a5e4ad8a-8166-463b-9c05-4516380eee7d";
const samples = 5;
const profile = process.argv.includes("--profile-plan");
let providerBoundaryMs = 0;
const originalProvider = registry.get("custom");
const rows: { scenario: string; sample: number; runtime: AgentRuntimeName; runId: string;
  durationMs: number; modelMs: number; providerBoundaryMs: number | null; tokens: number; requests: number; tools: number; exactOutputMatch: boolean }[] = [];
try {
  assert.ok(process.argv.includes("--run"), "Explicit --run required");
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(new URL(config.databaseUrl).hostname));
  assert.equal(agentRuntimeConfig.sdkTracingEnabled, false);
  const [agent] = await sql`SELECT a.* FROM agents a JOIN organizations o ON o.id=a.organization_id
    WHERE o.id=${orgId} AND o.name='SDK Pilot' AND a.name='SDK Pilot Agent'`;
  assert.ok(agent);
  if (profile) registry.register("custom", { chat: async (...args) => {
    const started = performance.now();
    try { return await originalProvider.chat(...args); }
    finally { providerBoundaryMs += performance.now()-started; }
  } });
  const { chatWithAgent } = await import("../../engine");
  const scenarios = [
    { mode: "plan" as const, tool: "save_document", name: "paired-profile.md",
      output: "# Profil Rani\n\nRani adalah penulis.\n\n## Tentang\nMenulis cerita pendek.\n\n## Kontak\nrani@example.test",
    },
    { mode: "agent" as const, tool: "save_output_file", name: "paired-profile.html",
      output: '<!doctype html><html lang="id"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Rani</title><main><h1>Rani</h1><p>Penulis</p><a href="mailto:rani@example.test">Kontak</a></main></html>',
    },
  ];
  if (profile) scenarios.splice(1);
  for (const scenario of scenarios) for (let sample=0; sample<samples; sample++) {
    const order: AgentRuntimeName[] = sample%2 ? ["openai-agents", "legacy"] : ["legacy", "openai-agents"];
    for (const runtime of order) {
      const content = `SDK paired benchmark ${profile ? "profile " : ""}${scenario.mode}. Gunakan ${scenario.tool} tepat sekali untuk menyimpan ${scenario.name} dengan isi persis berikut, lalu jawab OK. Jangan gunakan tool lain atau workspace.\n\n${scenario.output}`;
      const saved = await sql`SELECT r.id,r.conversation_id FROM coding_runs r JOIN messages m ON m.id=r.prompt_message_id
        WHERE r.organization_id=${orgId} AND r.user_id=${agent.owner_user_id} AND r.agent_id=${agent.id}
        AND r.runtime=${runtime} AND m.content=${content} ORDER BY r.created_at`;
      assert.ok(saved.length<=samples, "Unexpected extra benchmark runs; inspect before continuing");
      if (saved.length>sample) assert.ok(process.argv.includes("--resume"), "Existing benchmark runs require --resume");
      if (process.argv.includes("--report-only")) assert.ok(saved[sample], "Report-only must not invoke missing samples");
      providerBoundaryMs = 0;
      const result = saved[sample] ? { conversation: { id: saved[sample]!.conversation_id } } : await chatWithAgent({ orgId, userId: agent.owner_user_id, agent,
        source: "dashboard", channelRole: "owner", forceNew: true, mode: scenario.mode, runtime,
        content,
        signal: AbortSignal.timeout(120_000) });
      const [run] = await sql`SELECT r.id,r.status,r.runtime,r.total_tokens,
        extract(epoch FROM (r.completed_at-r.created_at))*1000 AS duration_ms,
        (SELECT count(*)::int FROM agent_model_requests m WHERE m.run_id=r.id) AS requests,
        (SELECT coalesce(sum(m.duration_ms),0)::int FROM agent_model_requests m WHERE m.run_id=r.id) AS model_ms,
        (SELECT coalesce(sum(m.tool_count),0)::int FROM agent_model_requests m WHERE m.run_id=r.id) AS tools
        FROM coding_runs r WHERE r.organization_id=${orgId} AND r.conversation_id=${result.conversation.id}`;
      assert.equal(run?.status, "completed");
      assert.equal(run.runtime, runtime);
      const outputs = await sql`SELECT v.content FROM chat_artifacts a JOIN chat_artifact_revisions v ON v.artifact_id=a.id
        WHERE a.organization_id=${orgId} AND a.user_id=${agent.owner_user_id}
        AND a.source_key=${`${scenario.mode==="plan" ? "document" : "file"}:${result.conversation.id}:${scenario.name}`}`;
      assert.equal(outputs.length, 1, "Exactly one artifact revision required");
      assert.equal(outputs[0]!.content.trimEnd(), scenario.output.trimEnd(), "Benchmark content differs beyond trailing whitespace");
      assert.equal(run.tools, 1, "Exactly one model-requested tool call required");
      rows.push({ scenario: scenario.mode, sample, runtime, runId: run.id, durationMs: Math.round(Number(run.duration_ms)),
        modelMs: run.model_ms, providerBoundaryMs: profile && !saved[sample] ? Math.round(providerBoundaryMs) : null,
        tokens: Number(run.total_tokens), requests: run.requests, tools: run.tools,
        exactOutputMatch: outputs[0]!.content===scenario.output });
      if (!process.argv.includes("--report-only")) console.log(JSON.stringify({ sample: rows.at(-1) }));
    }
  }
  const median = (values: number[]) => [...values].sort((a,b)=>a-b)[Math.floor(values.length/2)]!;
  const cohorts = scenarios.map(s => {
    const values = (runtime: AgentRuntimeName) => rows.filter(r=>r.runtime===runtime && r.scenario===s.mode);
    const metrics = (runtime: AgentRuntimeName) => ({ runtime, n: values(runtime).length,
      medianMs: median(values(runtime).map(r=>r.durationMs)), medianTokens: median(values(runtime).map(r=>r.tokens)),
      medianModelMs: median(values(runtime).map(r=>r.modelMs)),
      medianOutsideModelMs: median(values(runtime).map(r=>r.durationMs-r.modelMs)),
      medianProviderBoundaryMs: values(runtime).every(r=>r.providerBoundaryMs!==null) ? median(values(runtime).map(r=>r.providerBoundaryMs!)) : null });
    const legacy = metrics("legacy"), sdk = metrics("openai-agents");
    return { scenario: s.mode, legacy, sdk, latencyChangePercent: 100*(sdk.medianMs/legacy.medianMs-1),
      tokenChangePercent: 100*(sdk.medianTokens/legacy.medianTokens-1) };
  });
  const report = { evidence: "local-paired-real-engine-provider-artifacts", observedAt: new Date().toISOString(),
    cohorts, rows, limitations: ["Five samples per runtime/scenario", "Fixed synthetic output; no production cohort",
      "Fresh conversation each run; alternating runtime order", "No workspace/approval/browser; those have separate evidence",
      "Duration is persisted completed_at minus created_at, consistently for resumed and fresh samples",
      "Trailing whitespace differences are reported separately from task content matching",
      "Profile provider boundary includes stream callbacks; it is not pure network latency and is unavailable for reused samples",
      "--resume reuses completed runs; nonterminal runs require separate recovery and are never replaced"] };
  if (process.argv.includes("--save-report")) await Bun.write(new URL(profile ? "./local-pilot-profile.json" : "./local-pilot-benchmark.json", import.meta.url), JSON.stringify(report, null, 2)+"\n");
  console.log(JSON.stringify(report, null, 2));
} finally {
  if (profile) registry.register("custom", originalProvider);
  await sql.end();
}
