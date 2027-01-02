import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OpenAIAgentRuntime } from "../openai/runtime";
import { scriptedProvider } from "../testing/scripted-provider";
import { development, heldOut } from "./catalog";
import { evaluate, record, report } from "./eval";
import { BatchQueue, collector, qualityConfig, type Span } from "./export";
import { identity, observe } from "./observe";
import { simulate } from "./simulate";

test("pilot defaults and separate endpoints", () => {
  expect(qualityConfig({})).toEqual({
    traceAllowed: true,
    tenant: undefined,
    rate: 0,
    evaluate: false,
    protect: "off",
  });
  const env = {
    KATAKU_TRACE_ENABLED: "true",
    KATAKU_TRACE_SAMPLE_RATE: "1",
    KATAKU_SYNTHETIC_ORG_ID: "fixture",
  };
  expect(qualityConfig(env).rate).toBe(1);
  expect(qualityConfig({ ...env, NODE_ENV: "production" }).tenant).toBeUndefined();
  expect(qualityConfig({ ...env, AGENT_SDK_TRACING_ENABLED: "yes" }).rate).toBe(0);
  expect(collector({})).toBeUndefined();
  expect(identity("a", "run", "key")).not.toBe(identity("b", "run", "key"));
});

test("sampling stays fixed across attempts and disabling it preserves the result", async () => {
  const samples = new Set<boolean>();
  for (let i = 0; i < 12; i++) {
    const runId = String(i);
    const traces: string[] = [];
    for (const rate of [0.5, 0.5, 0]) {
      const script = scriptedProvider([{ content: "ok", toolCalls: [] }]);
      const result = await observe(
        new OpenAIAgentRuntime(),
        {
          messages: [{ role: "user", content: "test" }],
          tools: [],
          provider: script.provider,
          model: "scripted",
          apiKey: "",
          maxRounds: 1,
          runTool: async () => "ok",
          executionContext: {
            organizationId: "fixture",
            userId: "test",
            agentId: "test",
            conversationId: "test",
            runId,
          },
        },
        {
          tenant: "fixture",
          key: "key",
          rate,
          sink: (span) => {
            if (span.name === "attempt") traces.push(span.traceId);
          },
        },
      );
      expect(result.content).toBe("ok");
      expect(script.requests.length).toBe(1);
    }
    samples.add(traces.length > 0);
    expect(traces.length === 0 || (traces.length === 2 && traces[0] === traces[1])).toBeTrue();
  }
  expect(samples.size).toBe(2);
});

test("scope, failed checkpoint and sink failure do not leak content or retry", async () => {
  const spans: Span[] = [];
  const marker = "FI_DUMMY_7391";
  for (const tenant of ["other", "fixture", "throw"]) {
    const script = scriptedProvider([{ content: marker, reasoning: marker, toolCalls: [] }]);
    const result = await observe(
      new OpenAIAgentRuntime(),
      {
        messages: [{ role: "user", content: marker }],
        provider: script.provider,
        model: marker,
        executionContext: {
          organizationId: "fixture",
          userId: marker,
          agentId: marker,
          conversationId: marker,
          runId: marker,
        },
        tools: [],
        maxRounds: 2,
        apiKey: marker,
        runTool: async () => marker,
        onRoundComplete: async () => {
          if (tenant !== "throw") throw new Error(marker);
        },
      },
      {
        tenant: tenant === "throw" ? "fixture" : tenant,
        key: "k",
        rate: 1,
        sink: (span) => {
          if (tenant === "throw") throw new Error(marker);
          spans.push(span);
        },
      },
    );
    expect(script.requests).toHaveLength(1);
    expect(result.status).toBe(tenant === "throw" ? "completed" : "failed");
    if (tenant === "other") expect(spans).toHaveLength(0);
  }
  expect(spans.some((s) => s.name === "checkpoint" && s.status.code === 2)).toBe(true);
  expect(JSON.stringify(spans)).not.toContain(marker);
});

test("bounded HTTP batch, partial rejection, 429, 503, timeout", async () => {
  const received: Request[] = [];
  let body = "";
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      received.push(req);
      body = await req.text();
      return Response.json(
        { partialSuccess: { rejectedSpans: "1" } },
        { status: [200, 429, 503][received.length - 1] },
      );
    },
  });
  try {
    const env = {
      FI_API_KEY: "dummy",
      FI_SECRET_KEY: "test",
      FI_PROJECT_NAME: "fixture",
      FI_BASE_URL: "http://localhost:8000",
      FI_TRACES_URL: server.url.origin,
    };
    expect(collector({ ...env, FI_TRACES_URL: env.FI_BASE_URL })).toBeUndefined();
    expect(collector({ ...env, FI_TRACES_URL: "https://example.org" })).toBeUndefined();
    const queue = new BatchQueue(collector(env)!, 2);
    const span: Span = {
      traceId: "a".repeat(32),
      spanId: "b".repeat(16),
      name: "model",
      startTimeUnixNano: "1",
      endTimeUnixNano: "2",
      status: { code: 1 },
      attributes: [],
    };
    for (let i = 0; i < 3; i++) {
      queue.push(span);
      queue.push(span);
      queue.push(span);
      await queue.flush();
    }
    expect(queue.counts).toEqual({
      accepted: 1,
      dropped: 3,
      rejected: 5,
      timeout: 0,
      quota: 2,
      unavailable: 2,
    });
    expect(received[0].headers.get("X-Api-Key")).toBe("dummy");
    expect(received[0].headers.get("X-Secret-Key")).toBe("test");
    expect(new URL(received[0].url).pathname).toBe("/v1/traces");
    expect(body).toContain("project_name");
    expect(body).not.toContain("dummy");
    const down = new BatchQueue(async () => {
      throw new DOMException("timeout", "TimeoutError");
    });
    down.push(span);
    await down.flush();
    expect(down.counts.timeout).toBe(1);
  } finally {
    server.stop(true);
  }
});

for (const fixture of [...development, ...heldOut])
  test("quality " + fixture.id, async () => {
    const dir = mkdtempSync(join(tmpdir(), "aq-test-"));
    const db = new Database(":memory:");
    try {
      const result = await simulate({
        fixture,
        dir,
        run: "test",
        trace: true,
        timeout: false,
        pauseMs: 0,
      });
      const { spans, evidence } = result;
      expect(new Set(spans.map((span) => span.traceId)).size).toBe(1);
      expect(JSON.stringify(spans)).not.toContain("FI_DUMMY_7391");
      if (fixture.id === "crash") {
        expect(evidence.mutations).toBe(1);
        expect(
          spans.some((s) => s.name === "tool" && JSON.stringify(s).includes("replayed")),
        ).toBeTrue();
      }
      if (fixture.id === "plan") expect(spans.filter((s) => s.name === "attempt")).toHaveLength(2);
      if (fixture.id === "timeout")
        expect(spans.some((s) => s.name === "model" && s.status.code === 2)).toBeTrue();
      if (fixture.id === "false-success")
        expect(evaluate(fixture, evidence).reason).toBe("false_success");
      expect(evaluate(fixture, {}).verdict).toBe("unknown");
      expect(evaluate(fixture, { ...evidence, authorized: false }).verdict).toBe("fail");
      for (let i = 0; i < 2; i++)
        expect(record(db, fixture, result.run, 1, evidence).verdict).toBe(fixture.label);
      expect(report(db)).toEqual([{ mode: fixture.mode, verdict: fixture.label, n: 1 }]);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
