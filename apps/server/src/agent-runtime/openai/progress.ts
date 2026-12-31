import type { LLMMessage, ToolCall } from "../../llm";
import { browserProgressKey, parseSources } from "../../coding/activity";
import { canonicalArguments } from "../decisions";

function batchSignature(calls: ToolCall[]) {
  return canonicalArguments(calls.map(({ name, arguments: args }) => [name, args]));
}

/** Rebuild progress from completed tool batches in the current user turn on resume. */
export class SdkToolProgress {
  private sources = new Set<string>();
  private browserContent = new Set<string>();
  private lastCalls = "";
  private lastOutputs = "";
  private repeats = 0;
  private dryResearchRounds = 0;

  constructor(history: LLMMessage[]) {
    let calls: ToolCall[] = [];
    let outputs = new Map<string, string>();
    let start = history.length;
    while (start > 0 && history[start - 1].role !== "user") start--;
    for (const message of history.slice(start)) {
      if (message.role === "assistant") {
        calls = message.toolCalls ?? [];
        outputs = new Map();
      } else if (message.role === "tool" && message.toolCallId) {
        outputs.set(message.toolCallId, message.content);
        if (calls.length && calls.every((call) => outputs.has(call.id))) {
          this.record(calls, outputs);
          calls = [];
        }
      }
    }
  }

  record(calls: ToolCall[], outputs: Map<string, string>) {
    const signature = batchSignature(calls);
    const results = canonicalArguments(calls.map((call) => outputs.get(call.id)));
    this.repeats =
      signature === this.lastCalls && results === this.lastOutputs ? this.repeats + 1 : 1;
    this.lastCalls = signature;
    this.lastOutputs = results;
    const before = this.sources.size + this.browserContent.size;
    for (const call of calls)
      for (const source of parseSources(call.name, outputs.get(call.id) ?? ""))
        this.sources.add(source.url);
    for (const call of calls)
      if (call.name === "computer_use") {
        const output = outputs.get(call.id) ?? "";
        const evidence = browserProgressKey(output);
        if (evidence) this.browserContent.add(evidence);
      }
    const researchOnly = calls.every(
      (call) => call.name === "web_search" || call.name === "computer_use",
    );
    this.dryResearchRounds =
      researchOnly && before === this.sources.size + this.browserContent.size
        ? this.dryResearchRounds + 1
        : 0;
  }

  researchStalled(limit: number) {
    return this.dryResearchRounds >= Math.max(1, limit);
  }
  repeated(limit: number) {
    return this.repeats >= Math.max(1, limit);
  }
  sameBatch(calls: ToolCall[]) {
    return calls.length > 0 && batchSignature(calls) === this.lastCalls;
  }
}
