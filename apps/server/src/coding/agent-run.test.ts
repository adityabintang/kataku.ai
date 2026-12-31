import { describe, expect, test } from "bun:test";
import type { LLMMessage, LLMProvider, LLMResult, ToolCall } from "../llm";
import { describeToolCall, mergeContinuedText, redactRunText, runCodingAgentLoop, summarizeToolOutput } from "./agent-run";

const call: ToolCall = { id: "call-1", name: "file_read", arguments: { path: "README.md" } };

function provider(results: LLMResult[]): LLMProvider {
  return {
    async chat() {
      const next = results.shift();
      if (!next) throw new Error("No fake result available");
      return next;
    },
  };
}

describe("coding agent loop", () => {
  test("records structured clarification and stops until the user answers", async () => {
    const events: import("@kataku/shared-types").RunEvent[] = [];
    const result = await runCodingAgentLoop({
      messages: [{ role: "user", content: "Build the project." }],
      tools: [],
      provider: provider([{
        content: "",
        toolCalls: [{
          id: "clarify-1",
          name: "ask_clarification",
          arguments: {
            question: "Which platform?",
            options: [
              { label: "Web", description: "Build a browser-based app." },
              { label: "Mobile", description: "Build an iOS and Android app." },
            ],
            allowCustom: true,
          },
        }],
      }]),
      apiKey: "test",
      model: "test-model",
      maxRounds: 3,
      clarificationToolName: "ask_clarification",
      runTool: async () => JSON.stringify({
        ok: false,
        error: {
          code: "clarification_required",
          message: "Which platform?",
          clarification: {
            question: "Which platform?",
            options: [
              { label: "Web", description: "Build a browser-based app." },
              { label: "Mobile", description: "Build an iOS and Android app." },
            ],
            allowCustom: true,
          },
        },
      }),
      onEvent: (event) => events.push(event),
    });

    expect(result.status).toBe("waiting_input");
    expect(result.content).toBe("Which platform?");
    expect(events.find((event) => event.type === "clarification")).toMatchObject({
      toolCallId: "clarify-1",
      clarification: {
        question: "Which platform?",
        options: [
          { label: "Web", description: "Build a browser-based app." },
          { label: "Mobile", description: "Build an iOS and Android app." },
        ],
        allowCustom: true,
        status: "pending",
      },
    });
  });

  test("runs tools, records approval state, and completes", async () => {
    const events: string[] = [];
    const messages: LLMMessage[] = [{ role: "user", content: "Fix the bug." }];
    const result = await runCodingAgentLoop({
      messages,
      tools: [],
      provider: provider([
        { content: "", toolCalls: [call] },
        { content: "Done.", toolCalls: [] },
      ]),
      apiKey: "test",
      model: "test-model",
      maxRounds: 3,
      runTool: async () => JSON.stringify({ error: { code: "approval_required" } }),
      onEvent: (event) => event.type !== "usage" && events.push(event.type),
    });

    expect(result.status).toBe("completed");
    expect(result.content).toBe("Done.");
    expect(result.rounds).toBe(1);
    expect(result.toolEvents).toEqual([{ name: "file_read", status: "approval_required" }]);
    expect(events).toEqual(["started", "tool_started", "tool_finished", "completed"]);
    expect(messages.at(-1)?.role).toBe("tool");
  });

  test("stops before the next provider turn when cancelled", async () => {
    const controller = new AbortController();
    const result = await runCodingAgentLoop({
      messages: [{ role: "user", content: "Stop me." }],
      tools: [],
      provider: provider([{ content: "", toolCalls: [call] }]),
      apiKey: "test",
      model: "test-model",
      maxRounds: 3,
      signal: controller.signal,
      runTool: async () => {
        controller.abort();
        return "ok";
      },
    });

    expect(result.status).toBe("cancelled");
    expect(result.content).toBe("Dihentikan.");
    expect(result.rounds).toBe(1);
  });

  test("fails instead of completing with pending tools", async () => {
    const result = await runCodingAgentLoop({
      messages: [{ role: "user", content: "Keep going." }],
      tools: [],
      provider: provider([
        { content: "", toolCalls: [call] },
        { content: "", toolCalls: [call] },
      ]),
      apiKey: "test",
      model: "test-model",
      maxRounds: 1,
      runTool: async () => "ok",
    });

    expect(result.status).toBe("failed");
    expect(result.rounds).toBe(1);
    expect(result.error).toContain("tool call yang tertunda");
  });

  test("continues past the progress interval and executes the next tool", async () => {
    const results: LLMResult[] = Array.from({ length: 26 }, (_, index) => ({
      content: "",
      toolCalls: [{ ...call, id: `call-${index + 1}`, arguments: { path: `file-${index + 1}.txt` } }],
    }));
    results.push({ content: "Selesai.", toolCalls: [] });
    let executions = 0;
    const result = await runCodingAgentLoop({
      messages: [{ role: "user", content: "Finish all steps." }],
      tools: [],
      provider: provider(results),
      apiKey: "test",
      model: "test-model",
      maxRounds: 25,
      continueAfterRoundLimit: true,
      runTool: async () => {
        executions++;
        return "ok";
      },
    });

    expect(result.status).toBe("completed");
    expect(result.rounds).toBe(26);
    expect(executions).toBe(26);
    expect(result.content).toBe("Selesai.");
  });

  test("continues for 100 and 500 tool rounds without another user message", async () => {
    for (const total of [100, 500]) {
      const results: LLMResult[] = Array.from({ length: total }, (_, index) => ({
        content: "",
        toolCalls: [{ ...call, id: `long-${total}-${index}`, arguments: { path: `file-${index}.txt` } }],
      }));
      results.push({ content: `Selesai ${total}.`, toolCalls: [] });
      let executions = 0;
      const result = await runCodingAgentLoop({
        messages: [{ role: "user", content: "Finish the long task." }],
        tools: [],
        provider: provider(results),
        apiKey: "test",
        model: "test-model",
        maxRounds: 25,
        continueAfterRoundLimit: true,
        runTool: async () => {
          executions++;
          return "ok";
        },
      });
      expect(result.status).toBe("completed");
      expect(result.rounds).toBe(total);
      expect(executions).toBe(total);
    }
  });

  test("rejects an empty provider response instead of completing", async () => {
    const result = await runCodingAgentLoop({
      messages: [{ role: "user", content: "Do the work." }],
      tools: [],
      provider: provider([{ content: "", toolCalls: [] }]),
      apiKey: "test",
      model: "test-model",
      maxRounds: 25,
      runTool: async () => "ok",
    });
    expect(result.status).toBe("failed");
    expect(result.error).toContain("jawaban kosong");
  });

  test("continues truncated text without duplicating overlap", async () => {
    const result = await runCodingAgentLoop({
      messages: [{ role: "user", content: "Write it." }],
      tools: [],
      provider: provider([
        { content: "Bagian pertama dan sambung", toolCalls: [], finishReason: "length" },
        { content: "sambung selesai.", toolCalls: [], finishReason: "stop" },
      ]),
      apiKey: "test",
      model: "test-model",
      maxRounds: 25,
      runTool: async () => "ok",
    });

    expect(result.status).toBe("completed");
    expect(result.content).toBe("Bagian pertama dan sambung selesai.");
    expect(mergeContinuedText("abcXYZ", "XYZdef")).toBe("abcXYZdef");
  });
});

describe("Plan research", () => {
  const web = (id: number, name = "web_search"): LLMResult => ({
    content: "",
    toolCalls: [{ id: String(id), name, arguments: { query: String(id) } }],
  });
  const answer = { content: "Temuan yang tersedia.", toolCalls: [] };
  const plan = {
    mode: "plan" as const,
    tools: [{ name: "web_search", description: "Search", parameters: {} }],
    apiKey: "test",
    model: "test",
    maxRounds: 5,
  };

  test("executes round six and resets recovery after new sources", async () => {
    const messages: LLMMessage[] = [];
    const result = await runCodingAgentLoop({
      ...plan, messages,
      provider: provider([...Array.from({ length: 6 }, (_, i) => web(i)), answer]),
      runTool: async ({ id }) => Number(id) % 3 === 2
        ? `1. Source\nhttps://example.com/${id}`
        : "Pencarian web gagal: HTTP 500.",
    });
    expect(result.rounds).toBe(6);
    expect(result.content).toBe(answer.content);
    expect(messages.some((m) => m.role === "system" && m.content.includes("sumber alternatif"))).toBe(true);
  });

  test("summarizes without tools after repeated research failures", async () => {
    const outputs = [
      "Pencarian web tidak mengembalikan hasil yang bisa dibaca.",
      "computer_use membuka halaman, tetapi tidak menemukan teks yang bisa dibaca.",
      "computer_use gagal membuka halaman: HTTP 404.",
    ];
    const turns = [web(1), web(2, "computer_use"), web(3, "computer_use"), answer];
    const available: number[] = [];
    let streamed = "";
    const result = await runCodingAgentLoop({
      ...plan, messages: [],
      provider: { async chat(_, tools) { available.push(tools.length); return turns.shift()!; } },
      runTool: async () => outputs.shift()!,
      onModelText: async (text) => { streamed += text; },
    });
    expect(available).toEqual([1, 1, 1, 0]);
    expect(result.stopReason).toBe("research_stalled");
    expect(result.content).toContain("Hasil sementara");
    expect(result.content).toContain("3 pencarian");
    expect(result.content).toContain(answer.content);
    expect(streamed).toBe(result.content);
    expect(result.toolEvents.every((tool) => tool.status === "failed")).toBe(true);
  });

  test("does not execute unexpected summary tools or loop on provider failure", async () => {
    for (const extra of [[], [web(4)]]) {
      const result = await runCodingAgentLoop({
        ...plan, messages: [], provider: provider([web(1), web(2), web(3), ...extra]),
        runTool: async () => { throw new Error("timeout"); },
      });
      expect(result.stopReason).toBe("research_summary_unavailable");
      expect(result.content).toContain("Belum ada sumber");
      expect(result.toolEvents).toHaveLength(3);
    }
  });

  test("cancellation takes priority over research recovery", async () => {
    const controller = new AbortController();
    const result = await runCodingAgentLoop({
      ...plan, messages: [], signal: controller.signal, stallRecoveryLimit: 1,
      provider: provider([web(1)]),
      runTool: async () => { controller.abort(); return "Pencarian web gagal"; },
    });
    expect(result.status).toBe("cancelled");
  });

  test("still stops repeated non-research tools", async () => {
    const result = await runCodingAgentLoop({
      ...plan, messages: [], stallRepeatLimit: 2, stallRecoveryLimit: 0,
      provider: provider([{ content: "", toolCalls: [call] }, { content: "", toolCalls: [call] }]),
      runTool: async () => "ok",
    });
    expect(result.status).toBe("failed");
    expect(result.stopReason).toBe("repeated_tools");
    expect(result.rounds).toBe(1);
  });
});

describe("coding run event detail", () => {
  test("describes the exact command and folder", () => {
    expect(describeToolCall("command_run", { command: "bun test", cwd: "apps/server" })).toBe(
      "bun test  (di apps/server)",
    );
    expect(describeToolCall("command_run", { command: "ls", cwd: "." })).toBe("ls");
  });

  test("lists patch paths without file contents", () => {
    expect(
      describeToolCall("apply_patch", {
        ops: [
          { path: "landing/index.html", content: "isi rahasia file" },
          { path: "landing/style.css", content: "css" },
        ],
      }),
    ).toBe("landing/index.html, landing/style.css");
  });

  test("summarizes command output with exit code and duration", () => {
    const summary = summarizeToolOutput(
      JSON.stringify({ ok: true, stdout: "3 pass\n0 fail", exitCode: 0, durationMs: 42 }),
    );
    expect(summary.output).toBe("3 pass\n0 fail");
    expect(summary.exitCode).toBe(0);
    expect(summary.durationMs).toBe(42);
  });

  test("redacts secrets from commands and output", () => {
    expect(redactRunText("token=abc123 ghp_1234567890abcdefghijklmnop")).toContain(
      "[disembunyikan]",
    );
    expect(redactRunText("token=abc123")).not.toContain("abc123");
    expect(summarizeToolOutput(JSON.stringify({ stdout: "api_key=super-secret-value" })).output).not.toContain(
      "super-secret-value",
    );
  });
});

test("clarification keeps bounded distinct options and one recommendation on the waiting event", async () => {
  const question = "Simpan di mana?";
  const name = "ask_clarification";
  const options = [
    { label: " Lokal ", description: "Di perangkat", recommended: true, extra: "ignored" },
    { label: "Lokal" }, null, { label: "Akun", recommended: true }, { label: "Extra" },
  ];
  const events: unknown[] = [];
  const result = await runCodingAgentLoop({
    messages: [{ role: "user", content: "Buat aplikasi" }],
    tools: [], apiKey: "test", model: "test", maxRounds: 2,
    provider: provider([{ content: "", toolCalls: [{ id: "q", name, arguments: { question, options } }] }]),
    clarificationToolName: name,
    runTool: async () => JSON.stringify({ error: { code: "clarification_required", message: question } }),
    onEvent: event => { if (event.type === "waiting_input") events.push(event.clarification); },
  });
  expect(result.status).toBe("waiting_input");
  expect(events).toEqual([{ question, options: [
    { label: "Lokal", description: "Di perangkat", recommended: true },
    { label: "Akun", description: undefined, recommended: false },
  ] }]);
});
