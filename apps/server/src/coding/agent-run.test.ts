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
