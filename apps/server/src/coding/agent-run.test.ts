import { describe, expect, test } from "bun:test";
import type { LLMMessage, LLMProvider, LLMResult, ToolCall } from "../llm";
import { describeToolCall, redactRunText, runCodingAgentLoop, summarizeToolOutput } from "./agent-run";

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
      onEvent: (event) => events.push(event.type),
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

  test("bounds tool rounds", async () => {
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

    expect(result.status).toBe("completed");
    expect(result.rounds).toBe(1);
    expect(result.content).toBe("Belum ada jawaban dari model. Coba kirim lagi.");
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
