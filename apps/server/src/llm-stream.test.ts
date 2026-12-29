import { expect, test } from "bun:test";
import { registry } from "./llm";

test("streams visible text and reassembles parallel tool calls across SSE chunks", async () => {
  const original = globalThis.fetch;
  const encoder = new TextEncoder();
  const event = (delta: object, finish_reason: string | null = null) =>
    `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] })}\r\n\r\n`;
  const first = encoder.encode(event({ content: "Halo 👋", reasoning_content: "private" }));
  const split = first.indexOf(0xf0) + 1;
  globalThis.fetch = (async (_url, request) => {
    expect(JSON.parse(String(request?.body))).toMatchObject({ stream: true, reasoning_effort: "high" });
    return new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(first.slice(0, split));
        controller.enqueue(first.slice(split));
        controller.enqueue(encoder.encode(event({ tool_calls: [
          { index: 1, id: "second", function: { name: "read_file", arguments: '{"path":"' } },
          { index: 0, id: "first", function: { name: "list_files", arguments: "{}" } },
        ] })));
        controller.enqueue(encoder.encode(event({ tool_calls: [{ index: 1, function: { arguments: 'index.html"}' } }] }, "tool_calls")));
        controller.enqueue(encoder.encode("data: [DONE]\r\n\r\n"));
        controller.close();
      },
    }), { headers: { "Content-Type": "text/event-stream" } });
  }) as typeof fetch;
  try {
    const deltas: string[] = [];
    const thoughts: string[] = [];
    const result = await registry.get("openai").chat([], [], "test", "gpt-5-mini", undefined, {
      reasoningEffort: "high", onText: (delta) => { deltas.push(delta); },
      onReasoning: (delta) => { thoughts.push(delta); },
    });
    expect(deltas).toEqual(["Halo 👋"]);
    expect(thoughts).toEqual(["private"]);
    expect(result).toEqual({ content: "Halo 👋", reasoning: "private", toolCalls: [
      { id: "first", name: "list_files", arguments: {} },
      { id: "second", name: "read_file", arguments: { path: "index.html" } },
    ], finishReason: "tool_calls", usage: undefined });
  } finally {
    globalThis.fetch = original;
  }
});

test("rejects an interrupted stream instead of returning pending tool calls", async () => {
  const original = globalThis.fetch;
  const data = { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "tool", function: { name: "start_project", arguments: "{}" } }] } }] };
  globalThis.fetch = Object.assign(async () => new Response(`data: ${JSON.stringify(data)}\n\n`, {
    headers: { "Content-Type": "text/event-stream" },
  }), { preconnect: original.preconnect });
  try {
    await expect(registry.get("custom").chat([], [], "test", "model", undefined, { onText: () => {} })).rejects.toThrow("berakhir sebelum selesai");
  } finally {
    globalThis.fetch = original;
  }
});
