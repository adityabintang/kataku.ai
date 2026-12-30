/** Offline runtime overhead benchmark; never substitutes for provider/pilot evidence. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { AgentRuntimeRegistry } from "../registry";
import type { AgentRuntimeName } from "../runtime";
import { runtimeScenarios } from "./scenarios";
import { scriptedProvider } from "./scripted-provider";

const samples = Number(process.argv[2] ?? 20);
assert.ok(Number.isInteger(samples) && samples >= 5 && samples <= 1000, "Samples must be 5–1000");
const scenarios = runtimeScenarios.filter((s) => s.expected.status === "completed");
const names: AgentRuntimeName[] = ["legacy", "openai-agents"];
const registry = new AgentRuntimeRegistry();
const rows: {
  runtime: AgentRuntimeName; scenario: string; durationMs: number; ttftMs: number | null;
  cpuMicros: number; rssBytes: number; requests: number; toolCalls: number;
  completed: boolean; totalTokens: number | null;
}[] = [];

for (const scenario of scenarios) {
  for (let sample = -2; sample < samples; sample++) {
    // Alternate cohort ordering and discard two warmups per scenario/runtime.
    for (const runtime of sample % 2 === 0 ? names : [...names].reverse()) {
      const script = scriptedProvider(scenario.responses);
      let toolCalls = 0;
      let firstText: number | null = null;
      const cpuStart = process.cpuUsage();
      const start = performance.now();
      const result = await registry.get(runtime).run({
        messages: structuredClone(scenario.messages), tools: structuredClone(scenario.tools),
        provider: script.provider, apiKey: "fixture-only", model: "fixture-model", maxRounds: 3,
        onModelText: async (text) => { if (text && firstText === null) firstText = performance.now() - start; },
        runTool: async (call) => {
          toolCalls++;
          const output = scenario.outputs[call.id];
          assert.notEqual(output, undefined, "Unexpected tool dispatch");
          return output!;
        },
      });
      const durationMs = performance.now() - start;
      const cpu = process.cpuUsage(cpuStart);
      assert.equal(result.status, scenario.expected.status);
      assert.equal(result.content, scenario.expected.content);
      assert.equal(script.requests.length, scenario.expected.requests);
      assert.equal(toolCalls, scenario.expected.executed.length);
      assert.equal(script.remaining(), 0);
      // Missing usage is unknown, never zero. Scripted token values are not billed usage.
      const tokens = scenario.responses.map((response) => "error" in response ? undefined : response.usage?.totalTokens);
      if (sample >= 0) rows.push({ runtime, scenario: scenario.id, durationMs, ttftMs: firstText,
        cpuMicros: cpu.user + cpu.system, rssBytes: process.memoryUsage().rss,
        requests: script.requests.length, toolCalls, completed: result.status === "completed",
        totalTokens: tokens.every((token) => token !== undefined) ? tokens.reduce<number>((sum, n) => sum + n!, 0) : null });
    }
  }
}

function percentile(values: number[], fraction: number) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = (sorted.length - 1) * fraction;
  const low = Math.floor(index);
  return sorted[low]! + (sorted[Math.ceil(index)]! - sorted[low]!) * (index - low);
}
const cohorts = scenarios.flatMap((scenario) => names.map((runtime) => {
  const group = rows.filter((row) => row.runtime === runtime && row.scenario === scenario.id);
  return { scenario: scenario.id, runtime, n: group.length,
    completionRate: group.filter((row) => row.completed).length / group.length,
    p50DurationMs: percentile(group.map((row) => row.durationMs), 0.5)!,
    p95DurationMs: percentile(group.map((row) => row.durationMs), 0.95),
    p50TtftMs: percentile(group.flatMap((row) => row.ttftMs === null ? [] : [row.ttftMs]), 0.5),
    p50CpuMicros: percentile(group.map((row) => row.cpuMicros), 0.5),
    maxObservedProcessRssBytes: Math.max(...group.map((row) => row.rssBytes)),
    requestsPerRun: group.reduce((sum, row) => sum + row.requests, 0) / group.length,
    toolCallsPerRun: group.reduce((sum, row) => sum + row.toolCalls, 0) / group.length,
    totalTokens: null, retryRecoveryRate: null };
}));
const comparisons = scenarios.map((scenario) => {
  const [legacy, sdk] = names.map((name) => cohorts.find((c) => c.scenario === scenario.id && c.runtime === name)!);
  const medianDurationChange = sdk!.p50DurationMs / legacy!.p50DurationMs - 1;
  return { scenario: scenario.id, medianDurationChange, investigateOver15Percent: medianDurationChange > 0.15 };
});
console.log(JSON.stringify({ schemaVersion: 1, evidence: "scripted-provider-runtime-overhead",
  observedAt: new Date().toISOString(), bun: Bun.version, sdk: "0.25.0", samples,
  fixtureHash: createHash("sha256").update(JSON.stringify(scenarios)).digest("hex"),
  limitations: ["No provider latency or billing evidence", "No database, checkpoint I/O or external tools",
    "RSS is shared process observation, not isolated per runtime peak", "TTFT is time to first visible scripted delta",
    "Missing full token usage and retry/recovery metrics remain null", "Not a rollout acceptance report"],
  cohorts, comparisons, rows,
}, null, 2));
