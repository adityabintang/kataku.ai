/** Real configured custom provider, fixed synthetic prompt only, no application writes. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { sql } from "../../db";
import { decryptSecret } from "../../crypto";
import { registry } from "../../llm";
import { classifyProviderFailure } from "../retry";
import { AgentRuntimeRegistry } from "../registry";
import type { AgentRuntimeName } from "../runtime";
import { agentRuntimeConfig } from "../config";

const samples = Number(process.argv[2] ?? 5);
assert.ok(Number.isInteger(samples) && samples >= 5 && samples <= 20);
assert.equal(agentRuntimeConfig.sdkTracingEnabled, false, "Benchmark requires tracing disabled");
const rows: { runtime: AgentRuntimeName; durationMs: number; ttftMs: number | null;
  requests: number; tools: number; tokens: number | null; completed: boolean; failureCode?: string }[] = [];
try {
  const [configured] = await sql<{
    model_config: { model: string; baseUrl?: string }; encrypted_key: string;
  }[]>`SELECT a.model_config,c.encrypted_key FROM agents a JOIN LATERAL (
    SELECT encrypted_key FROM llm_credentials k WHERE k.organization_id=a.organization_id
      AND k.provider='custom' AND (k.agent_id=a.id OR k.agent_id IS NULL)
    ORDER BY (k.agent_id IS NULL),k.created_at DESC LIMIT 1
  ) c ON true WHERE a.model_config->>'provider'='custom' AND length(a.model_config->>'model')>0
    AND (${process.env.AGENT_SDK_SMOKE_AGENT_ID ?? ""}='' OR a.id::text=${process.env.AGENT_SDK_SMOKE_AGENT_ID ?? ""})
  ORDER BY a.created_at DESC LIMIT 1`;
  assert.ok(configured, "No custom provider configured");
  const provider = registry.get("custom");
  const apiKey = decryptSecret(configured.encrypted_key);
  const runtimes = new AgentRuntimeRegistry();
  const names: AgentRuntimeName[] = ["legacy", "openai-agents"];
  for (let sample = 0; sample < samples; sample++) {
    for (const runtime of sample % 2 === 0 ? names : [...names].reverse()) {
      const start = performance.now();
      let ttftMs: number | null = null;
      let requests = 0;
      let tools = 0;
      let tokens = 0;
      let usageComplete = true;
      let completed = false;
      let failureCode: string | undefined;
      try {
        const result = await runtimes.get(runtime).run({
          messages: [{ role: "user", content: "Call ping exactly once, then reply OK. This is a fixed integration fixture; do not perform other actions." }],
          tools: [{ name: "ping", description: "Return a fixed harmless acknowledgement.",
            parameters: { type: "object", properties: {}, additionalProperties: false } }],
          provider, apiKey, model: configured.model_config.model,
          baseUrl: configured.model_config.baseUrl, maxRounds: 3, signal: AbortSignal.timeout(45_000),
          onModelText: async (text) => { if (text && ttftMs === null) ttftMs = performance.now() - start; },
          onModelResult: async (result) => {
            requests++;
            usageComplete &&= result.usage?.source === "provider" && result.usage.totalTokens !== undefined;
            tokens += result.usage?.totalTokens ?? 0;
          },
          runTool: async (call) => {
            assert.equal(call.name, "ping");
            tools++;
            assert.equal(tools, 1, "Duplicate fixture tool call");
            return "fixture acknowledged";
          },
        });
        completed = result.status === "completed" && tools === 1 && !!result.content.trim();
        if (!completed) failureCode = "fixture_incomplete";
      } catch (error) {
        failureCode = classifyProviderFailure(error).code;
      }
      rows.push({ runtime, durationMs: performance.now() - start, ttftMs,
        requests, tools, tokens: usageComplete && requests > 0 ? tokens : null, completed, failureCode });
    }
  }
  const median = (values: number[]) => {
    if (!values.length) return null;
    const sorted = [...values].sort((a,b) => a-b);
    const mid = Math.floor(sorted.length/2);
    return sorted.length % 2 ? sorted[mid]! : (sorted[mid-1]! + sorted[mid]!)/2;
  };
  const cohorts = names.map((runtime) => {
    const group = rows.filter((row) => row.runtime === runtime);
    const successful = group.filter((row) => row.completed);
    return { runtime, n: group.length, completionRate: successful.length/group.length,
      successfulP50Ms: median(successful.map((row) => row.durationMs)),
      successfulP50TtftMs: median(successful.flatMap((row) => row.ttftMs === null ? [] : [row.ttftMs])),
      successfulP50Tokens: successful.every((row) => row.tokens !== null)
        ? median(successful.map((row) => row.tokens!)) : null };
  });
  console.log(JSON.stringify({ evidence: "real-custom-provider-fixed-fixture", observedAt: new Date().toISOString(),
    modelConfigurationHash: createHash("sha256").update(JSON.stringify(configured.model_config)).digest("hex"),
    bun: Bun.version, samples, cohorts, rows,
    limitations: ["Small sample; one configured custom model", "No production tasks or checkpoint I/O",
      "TTFT is first visible answer delta; may include tool request time", "Not a production promotion decision"] }, null, 2));
  if (rows.some((row) => !row.completed)) process.exitCode = 1;
} finally {
  await sql.end();
}
