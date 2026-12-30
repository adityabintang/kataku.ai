import type { CodingRunEvent } from "../../coding/agent-run";
import { describeToolCall, summarizeToolOutput } from "../../coding/agent-run";
import {
  builtinFailed,
  clipText,
  errorStack,
  parseSources,
  redactArgs,
} from "../../coding/activity";
import type { LLMResult, ToolCall } from "../../llm";
import type { AgentRuntimeInput } from "../runtime";

/** Single owner for SDK-to-Kataku activity mapping; provider hooks only report once. */
export class KatakuEventAdapter {
  readonly toolEvents: { name: string; status: string }[] = [];
  private started = new Map<string, number>();

  constructor(private readonly input: AgentRuntimeInput) {}

  emit(event: Omit<CodingRunEvent, "at">) {
    this.input.onEvent?.({ ...event, at: new Date().toISOString() });
  }

  async modelResult(result: LLMResult, durationMs: number) {
    if (result.replayed) {
      await this.input.onModelResult?.(result, durationMs);
      return;
    }
    if (result.reasoning?.trim())
      this.emit({ type: "reasoning", text: clipText(result.reasoning, 12_000) });
    this.emit({
      type: "usage",
      usage: {
        model: this.input.model,
        inputTokens: result.usage?.inputTokens ?? 0,
        outputTokens: result.usage?.outputTokens ?? 0,
        estimated: result.usage?.source !== "provider",
        ...(result.usage?.reasoningTokens !== undefined
          ? { reasoningTokens: result.usage.reasoningTokens }
          : {}),
        ...(this.input.contextWindow ? { contextWindow: this.input.contextWindow } : {}),
      },
    });
    await this.input.onModelResult?.(result, durationMs);
  }

  toolStarted(call: ToolCall) {
    this.started.set(call.id, Date.now());
    this.toolEvents.push({ name: call.name, status: "running" });
    this.emit({
      type: "tool_started",
      toolName: call.name,
      toolCallId: call.id,
      detail: clipText(describeToolCall(call.name, call.arguments), 500),
      args: redactArgs(call.name, call.arguments),
    });
  }

  toolFinished(call: ToolCall, output: string, failure?: unknown) {
    let status = failure || builtinFailed(call.name, output) ? "failed" : "done";
    let clarification: string | undefined;
    let structuredResult = false;
    try {
      const result = JSON.parse(output);
      structuredResult = typeof result?.ok === "boolean";
      if (result.error?.code === "clarification_required") {
        clarification = result.error.message;
        status = "done";
      } else if (result.error?.code === "approval_required") status = "approval_required";
      else if (result.ok === false) status = "failed";
      else if (result.ok === true && !failure) status = "done";
    } catch {
      /* plain text tool result */
    }
    // Historical shell tools return proposal text. Native approvals return an
    // explicit JSON result, including the completed output consumed on resume.
    const awaitingShell =
      call.name === "run_shell_command" && !structuredResult && status === "done";
    if (awaitingShell) status = "approval_required";
    this.toolEvents[this.toolEvents.length - 1] = { name: call.name, status };
    const summary = clarification ? {} : summarizeToolOutput(output);
    this.emit({
      type: "tool_finished",
      toolName: call.name,
      toolCallId: call.id,
      status,
      ...summary,
      durationMs: summary.durationMs ?? Date.now() - (this.started.get(call.id) ?? Date.now()),
      ...(failure ? { stack: errorStack(failure) } : {}),
      ...(status === "done" ? { sources: parseSources(call.name, output) } : {}),
    });
    this.started.delete(call.id);
    return { status, clarification };
  }
}
