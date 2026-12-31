import type { LLMMessage, ToolCall, ToolDef } from "../../llm";
import type { ScriptedResponse } from "./scripted-provider";

export interface RuntimeScenario {
  id: string;
  messages: LLMMessage[];
  tools: ToolDef[];
  responses: ScriptedResponse[];
  outputs: Record<string, string>;
  abortAfterTool?: boolean;
  expected: {
    status: "completed" | "waiting" | "waiting_input" | "cancelled" | "failed";
    content?: string;
    executed: string[];
    requests: number;
    checkpointCount: number;
  };
}

const read: ToolCall = { id: "fixture-read", name: "file_read", arguments: { path: "README.md" } };
const mutate: ToolCall = {
  id: "fixture-write",
  name: "apply_patch",
  arguments: { ops: [{ type: "write", path: "fixture.txt", content: "Proposed change" }] },
};
const question: ToolCall = {
  id: "fixture-question",
  name: "ask_clarification",
  arguments: { question: "Which project?", options: [{ label: "Current", recommended: true }] },
};
const definition = (call: ToolCall): ToolDef => ({
  name: call.name,
  description: `Fixture ${call.name}`,
  parameters: { type: "object", additionalProperties: true },
});
const messages: LLMMessage[] = [{ role: "user", content: "Complete the fixture task." }];
const answer: ScriptedResponse = { content: "Fixture complete.", toolCalls: [] };

/** Expectations describe observable behavior, not SDK-specific implementation details. */
export const runtimeScenarios: RuntimeScenario[] = [
  {
    id: "final-answer",
    messages,
    tools: [],
    responses: [answer],
    outputs: {},
    expected: {
      status: "completed",
      content: "Fixture complete.",
      executed: [],
      requests: 1,
      checkpointCount: 0,
    },
  },
  {
    id: "tool-and-streaming",
    messages,
    tools: [definition(read)],
    responses: [
      {
        content: "",
        reasoning: "Checking the fixture.",
        toolCalls: [read],
        usage: { inputTokens: 30, outputTokens: 5, totalTokens: 35, source: "provider" },
      },
      answer,
    ],
    outputs: { [read.id]: "Fixture README" },
    expected: {
      status: "completed",
      content: "Fixture complete.",
      executed: [read.id],
      requests: 2,
      checkpointCount: 1,
    },
  },
  {
    id: "approval-interruption",
    messages,
    tools: [definition(mutate)],
    responses: [{ content: "", toolCalls: [mutate] }],
    outputs: {
      [mutate.id]: JSON.stringify({
        ok: false,
        error: { code: "approval_required", message: "Review proposal." },
      }),
    },
    expected: { status: "waiting", executed: [mutate.id], requests: 1, checkpointCount: 1 },
  },
  {
    id: "clarification-before-mutation",
    messages,
    tools: [definition(mutate), definition(question)],
    responses: [{ content: "", toolCalls: [mutate, question] }],
    outputs: {
      [question.id]: JSON.stringify({
        ok: false,
        error: { code: "clarification_required", message: "Which project?" },
      }),
    },
    expected: {
      status: "waiting_input",
      content: "Which project?",
      executed: [question.id],
      requests: 1,
      checkpointCount: 1,
    },
  },
  {
    id: "cancellation-after-tool",
    messages,
    tools: [definition(read)],
    responses: [{ content: "", toolCalls: [read] }],
    outputs: { [read.id]: "Fixture README" },
    abortAfterTool: true,
    expected: { status: "cancelled", executed: [read.id], requests: 1, checkpointCount: 1 },
  },
  {
    id: "provider-error",
    messages,
    tools: [],
    responses: [{ error: "Provider error 503: fixture unavailable" }],
    outputs: {},
    expected: { status: "failed", executed: [], requests: 1, checkpointCount: 0 },
  },
];
