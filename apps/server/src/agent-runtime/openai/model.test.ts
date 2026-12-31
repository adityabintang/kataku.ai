import { expect, test } from "bun:test";
import { Agent, tool, type ModelRequest, type StreamEvent } from "@openai/agents";
import { z } from "zod";
import { registry, type LLMProvider } from "../../llm";
import { scriptedProvider } from "../testing/scripted-provider";
import { fromSdkMessages, toSdkMessages } from "./messages";
import { KatakuModel } from "./model";
import { createSdkRunner } from "./runner";
import { normalizeMarkdownAnswer } from "../../markdown";

test("browser answer retries DSML once without tools and publishes only the summary", async () => {
  const markup = "<｜DSML｜ calls><｜DSML｜ invoke name=\"update_plan\">";
  const fixture = scriptedProvider([
    { content: markup, toolCalls: [] },
    { content: "Three verified quotes.", toolCalls: [] },
  ]);
  const model = new KatakuModel({ provider: fixture.provider, apiKey: "fixture", model: "fixture" });
  const input = toSdkMessages([
    { role: "user", content: "Read quotes" },
    { role: "assistant", content: "", toolCalls: [{ name: "computer_use", id: "a", arguments: { action: "snapshot" } }] },
    { role: "tool", name: "computer_use", toolCallId: "a", content: "Halaman: Quotes\nURL: https://quotes.toscrape.com/js/page/2/" },
  ]);
  let streamed = "";
  for await (const event of model.getStreamedResponse(request({ input })))
    if (event.type === "output_text_delta") streamed += event.delta;
  expect(streamed).toBe("Three verified quotes.");
  expect(fixture.requests).toHaveLength(2);
  expect(fixture.requests[1]!.tools).toEqual([]);
  expect(normalizeMarkdownAnswer("**Hasil sementara**\n\n" + markup)).not.toContain("DSML");
  expect(normalizeMarkdownAnswer("* *Hasil sementara**\n\n" + markup)).not.toContain("DSML");
});

const request = (extra: Partial<ModelRequest> = {}): ModelRequest => ({
  input: "Fixture request",
  modelSettings: {},
  tools: [],
  outputType: "text",
  handoffs: [],
  tracing: false,
  ...extra,
});

test("round-trips chat history with ordered function calls and results", () => {
  const messages = [
    { role: "system" as const, content: "Fixture instructions" },
    { role: "user" as const, content: "Read." },
    {
      role: "assistant" as const,
      content: "Checking.",
      toolCalls: [
        { id: "a", name: "read", arguments: { path: "a" } },
        { id: "b", name: "read", arguments: { path: "b" } },
      ],
    },
    { role: "tool" as const, name: "read", toolCallId: "a", content: "A" },
    { role: "tool" as const, name: "read", toolCallId: "b", content: "B" },
  ];
  expect(fromSdkMessages(toSdkMessages(messages))).toEqual(messages);
  expect(() =>
    fromSdkMessages([{ type: "function_call", callId: "a", name: "read", arguments: "[]" }]),
  ).toThrow("JSON object");
  expect(() =>
    fromSdkMessages([{ role: "user", content: [{ type: "input_image", image: "fixture" }] }]),
  ).toThrow("Unsupported");
});

test("Runner uses the existing provider with function definitions/results and exact per-run settings", async () => {
  const fixture = scriptedProvider([
    {
      content: "",
      toolCalls: [{ id: "sdk-call", name: "read", arguments: { path: "README.md" } }],
      usage: { inputTokens: 40, outputTokens: 5, totalTokens: 45, source: "provider" },
    },
    { content: "Read complete.", toolCalls: [] },
  ]);
  const observed: { key: string; model: string; url?: string; effort?: string }[] = [];
  const provider: LLMProvider = {
    chat: async (messages, tools, key, model, url, options) => {
      observed.push({ key, model, url, effort: options?.reasoningEffort });
      return fixture.provider.chat(messages, tools, key, model, url, options);
    },
  };
  const accounting: string[] = [];
  const model = new KatakuModel({
    provider,
    apiKey: "custom-fixture-key",
    model: "user-model",
    baseUrl: "https://provider.example/v1",
    reasoningEffort: "high",
    onResult: async (result) => {
      accounting.push(result.usage!.source);
    },
  });
  const calls: string[] = [];
  const agent = new Agent({
    name: "fixture",
    model,
    tools: [
      tool({
        name: "read",
        description: "Fixture reader",
        parameters: z.object({ path: z.string() }),
        execute: async ({ path }) => {
          calls.push(path);
          return "Fixture file";
        },
      }),
    ],
  });
  const result = await createSdkRunner().run(agent, "Read README.");
  expect(result.finalOutput).toBe("Read complete.");
  expect(calls).toEqual(["README.md"]);
  expect(observed).toEqual(
    Array.from({ length: 2 }, () => ({
      key: "custom-fixture-key",
      model: "user-model",
      url: "https://provider.example/v1",
      effort: "high",
    })),
  );
  expect(fixture.requests[0]!.tools[0]!.parameters).toMatchObject({
    type: "object",
    required: ["path"],
  });
  expect(fixture.requests[1]!.messages.at(-1)).toMatchObject({
    role: "tool",
    toolCallId: "sdk-call",
    content: "Fixture file",
  });
  expect(accounting).toEqual(["provider", "estimated"]);
  expect(JSON.stringify(model)).not.toContain("custom-fixture-key");
});

test("stream emits text and provider reasoning once, including non-streaming fallback", async () => {
  for (const fallback of [false, true]) {
    const source: LLMProvider = {
      chat: async (_messages, _tools, _key, _model, _url, options) => {
        if (!fallback) {
          await options?.onText?.("Hello ");
          await options?.onText?.("fixture");
          await options?.onReasoning?.("Provider reasoning");
        }
        return {
          content: "Hello fixture",
          reasoning: "Provider reasoning",
          toolCalls: [],
          usage: { inputTokens: 20, outputTokens: 4, totalTokens: 24, source: "provider" },
        };
      },
    };
    const model = new KatakuModel({ provider: source, apiKey: "fixture", model: "fixture" });
    const events: StreamEvent[] = [];
    for await (const event of model.getStreamedResponse(request())) events.push(event);
    expect(
      events
        .filter((e) => e.type === "output_text_delta")
        .map((e) => (e.type === "output_text_delta" ? e.delta : ""))
        .join(""),
    ).toBe("Hello fixture");
    expect(events.filter((e) => e.type === "model")).toHaveLength(1);
    const completed = events.filter((e) => e.type === "response_done");
    expect(completed).toHaveLength(1);
    expect(completed[0]?.type === "response_done" && completed[0].response.usage.totalTokens).toBe(
      24,
    );
    expect(
      completed[0]?.type === "response_done" && completed[0].response.providerData?.usageSource,
    ).toBe("provider");
  }
});

test("Runner consumes the custom streaming Model instead of requesting a second response", async () => {
  const fixture = scriptedProvider([
    { content: "Streamed final.", reasoning: "Provider note", toolCalls: [] },
  ]);
  const agent = new Agent({
    name: "stream",
    model: new KatakuModel({ provider: fixture.provider, apiKey: "fixture", model: "fixture" }),
  });
  const stream = await createSdkRunner().run(agent, "Stream.", { stream: true });
  let text = "";
  for await (const event of stream) {
    if (event.type === "raw_model_stream_event" && event.data.type === "output_text_delta")
      text += event.data.delta;
  }
  await stream.completed;
  expect(stream.finalOutput).toBe("Streamed final.");
  expect(text).toBe("Streamed final.");
  expect(fixture.requests).toHaveLength(1);
});

test("cancellation and provider failures propagate without SDK model retries", async () => {
  const controller = new AbortController();
  const fixture = scriptedProvider([{ content: "Unused", toolCalls: [] }]);
  controller.abort();
  const cancelled = new KatakuModel({
    provider: fixture.provider,
    apiKey: "fixture",
    model: "fixture",
  });
  await expect(cancelled.getResponse(request({ signal: controller.signal }))).rejects.toThrow();
  expect(fixture.requests).toHaveLength(0);
  for (const status of [401, 403, 429, 503]) {
    const source = scriptedProvider([{ error: `Provider error ${status}: fixture failure` }]);
    const agent = new Agent({
      name: "failure",
      model: new KatakuModel({ provider: source.provider, apiKey: "fixture", model: "fixture" }),
    });
    await expect(createSdkRunner().run(agent, "Fail.")).rejects.toThrow(`Provider error ${status}`);
    expect(source.requests).toHaveLength(1);
  }
});

test("parallel model instances never share tenant keys, endpoints or models", async () => {
  const observed: string[] = [];
  const source: LLMProvider = {
    chat: async (_m, _t, key, model, url) => {
      await Promise.resolve();
      observed.push(`${key}|${model}|${url}`);
      return { content: model, toolCalls: [] };
    },
  };
  await Promise.all(
    ["a", "b"].map((id) =>
      new KatakuModel({
        provider: source,
        apiKey: `key-${id}`,
        model: `model-${id}`,
        baseUrl: `https://${id}.example/v1`,
      }).getResponse(request()),
    ),
  );
  expect(observed.sort()).toEqual([
    "key-a|model-a|https://a.example/v1",
    "key-b|model-b|https://b.example/v1",
  ]);
});

test("custom Chat Completions endpoint rejects streaming then succeeds on the same endpoint", async () => {
  const originalFetch = globalThis.fetch;
  const seen: { endpoint: string; payload: Record<string, unknown> }[] = [];
  globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
    const payload = JSON.parse(String(init?.body));
    seen.push({ endpoint: String(url), payload });
    return payload.stream
      ? new Response("streaming is not supported", { status: 400 })
      : Response.json({
          choices: [
            {
              message: { content: "Fallback complete.", reasoning_content: "Provider note" },
              finish_reason: "stop",
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
        });
  }) as typeof fetch;
  try {
    const model = new KatakuModel({
      provider: registry.get("custom"),
      apiKey: "fixture-key",
      model: "custom-model",
      baseUrl: "https://custom.example/v1",
    });
    const agent = new Agent({ name: "fallback", model });
    const stream = await createSdkRunner().run(agent, "Fallback.", { stream: true });
    for await (const _event of stream) {
      /* drain */
    }
    await stream.completed;
    expect(stream.finalOutput).toBe("Fallback complete.");
    expect(seen.map((s) => s.endpoint)).toEqual([
      "https://custom.example/v1/chat/completions",
      "https://custom.example/v1/chat/completions",
    ]);
    for (const call of seen) {
      expect(call.payload.model).toBe("custom-model");
      expect(call.payload).not.toHaveProperty("previous_response_id");
      expect(call.payload).not.toHaveProperty("instructions");
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("truncated or invalid tool arguments cannot reach dispatch", async () => {
  for (const response of [
    { content: "Partial", toolCalls: [], finishReason: "length" },
    {
      content: "",
      toolCalls: [{ id: "bad", name: "read", arguments: [] as unknown as Record<string, unknown> }],
    },
  ]) {
    const source = scriptedProvider([response]);
    const model = new KatakuModel({
      provider: source.provider,
      apiKey: "fixture",
      model: "fixture",
    });
    await expect(model.getResponse(request())).rejects.toThrow();
  }
});
