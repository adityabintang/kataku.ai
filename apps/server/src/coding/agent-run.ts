import type { RunEvent } from "@kataku/shared-types";
import { estimateTokens } from "../agent-runtime/context";
import type { LLMMessage, LLMProvider, ReasoningEffort, ToolCall, ToolDef } from "../llm";
import {
  builtinFailed,
  commitFromOutput,
  errorStack,
  parseSources,
  redact,
  redactArgs,
  redactRunText,
} from "./activity";

export type CodingRunStatus = "running" | "completed" | "cancelled" | "failed" | "waiting" | "waiting_input" | "paused" | "retrying" | "queued";

export type CodingRunEvent = RunEvent;

export { redactRunText };

function clip(value: string, max = 4000): string {
  const text = redact(value);
  return text.length > max ? `${text.slice(0, max)}\n[output dipotong]` : text;
}

function firstString(args: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = args[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

/** One-line, human readable summary of what a tool call will do. Never includes file contents. */
export function describeToolCall(name: string, rawArgs: unknown): string {
  const args = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<string, unknown>;
  switch (name) {
    case "command_run": {
      const command = firstString(args, ["command"]) ?? "perintah";
      const cwd = firstString(args, ["cwd"]);
      return cwd && cwd !== "." ? `${command}  (di ${cwd})` : command;
    }
    case "file_read":
    case "file_list":
    case "file_search": {
      const target = firstString(args, ["path", "query"]);
      return target ? `${name} ${target}` : name;
    }
    case "apply_patch": {
      const ops = Array.isArray(args.ops) ? args.ops : [];
      const paths = ops
        .map((op) =>
          op && typeof op === "object" ? String((op as Record<string, unknown>).path ?? "") : "",
        )
        .filter(Boolean);
      if (!paths.length) return "apply_patch";
      const shown = paths.slice(0, 3).join(", ");
      return paths.length > 3 ? `${shown}, +${paths.length - 3} file` : shown;
    }
    case "git_commit": {
      const message = firstString(args, ["message"]);
      return message ? `git commit: ${message.slice(0, 120)}` : "git commit";
    }
    case "git_push": {
      const branch = firstString(args, ["branch"]);
      return branch ? `git push ke ${branch}` : "git push";
    }
    case "workspace_create": {
      const repo = firstString(args, ["repositoryUrl", "repo", "url"]);
      return repo ? `workspace dari ${repo}` : "workspace baru";
    }
    default:
      return name;
  }
}

/** Short readable result of a tool call, extracted from the runtime JSON. */
export function summarizeToolOutput(output: string): {
  output?: string;
  exitCode?: number;
  durationMs?: number;
  error?: string;
} {
  try {
    const parsed = JSON.parse(output) as Record<string, unknown>;
    const error =
      parsed.error && typeof parsed.error === "object"
        ? String((parsed.error as Record<string, unknown>).message ?? "")
        : "";
    const streams = [parsed.stdout, parsed.stderr]
      .filter((value): value is string => typeof value === "string" && value !== "")
      .join("\n");
    if (streams.trim() || (typeof parsed.stdout === "string" && typeof parsed.exitCode === "number")) {
      return {
        output: clip(streams),
        ...(typeof parsed.exitCode === "number" ? { exitCode: parsed.exitCode } : {}),
        ...(typeof parsed.durationMs === "number" ? { durationMs: parsed.durationMs } : {}),
        ...(error ? { error: clip(error, 500) } : {}),
      };
    }
    if (error) return { error: clip(error, 1000) };
    if (parsed.data !== undefined) {
      const data = JSON.stringify(parsed.data);
      return { output: clip(data, 1500) };
    }
    return {};
  } catch {
    return output.trim() ? { output: clip(output, 1500) } : {};
  }
}

export interface CodingAgentLoopInput {
  messages: LLMMessage[];
  tools: ToolDef[];
  provider: LLMProvider;
  apiKey: string;
  model: string;
  baseUrl?: string;
  reasoningEffort?: ReasoningEffort;
  maxRounds: number;
  continueAfterRoundLimit?: boolean;
  stallRepeatLimit?: number;
  stallRecoveryLimit?: number;
  pauseForApproval?: boolean;
  requireFinalAnswer?: boolean;
  clarificationToolName?: string;
  signal?: AbortSignal;
  runTool: (call: ToolCall) => Promise<string>;
  onEvent?: (event: CodingRunEvent) => void;
  onModelWait?: () => Promise<void>;
  onModelText?: (delta: string) => Promise<void>;
  onModelReasoning?: (delta: string) => Promise<void>;
  /** Known context window of the model, attached to usage events. */
  contextWindow?: number;
  onModelResult?: (result: Awaited<ReturnType<LLMProvider["chat"]>>, durationMs: number) => Promise<void>;
  onRoundComplete?: (messages: LLMMessage[], rounds: number) => Promise<void>;
}

export interface CodingAgentLoopResult {
  content: string;
  messages: LLMMessage[];
  toolEvents: { name: string; status: string }[];
  rounds: number;
  status: Exclude<CodingRunStatus, "running"> | "waiting";
  error?: string;
  clarification?: boolean;
}

function emit(input: CodingAgentLoopInput, event: Omit<CodingRunEvent, "at">): void {
  input.onEvent?.({ ...event, at: new Date().toISOString() });
}

function aborted(signal?: AbortSignal): boolean {
  return signal?.aborted === true;
}

export function mergeContinuedText(previous: string, next: string): string {
  if (!previous) return next;
  if (!next) return previous;
  const maxOverlap = Math.min(previous.length, next.length, 2_000);
  for (let size = maxOverlap; size >= 1; size--) {
    if (previous.slice(-size) === next.slice(0, size)) return previous + next.slice(size);
  }
  return previous + next;
}

export async function runCodingAgentLoop(
  input: CodingAgentLoopInput,
): Promise<CodingAgentLoopResult> {
  const toolEvents: { name: string; status: string }[] = [];
  let rounds = 0;
  emit(input, { type: "started" });

  const askModel = async () => {
    await input.onModelWait?.();
    const startedAt = Date.now();
    let pending = "";
    let thought = "";
    let lastSent = 0;
    let thoughtStarted: number | undefined;
    let answerStarted: number | undefined;
    const flush = async () => {
      if (aborted(input.signal)) return;
      if (thought && input.onModelReasoning) {
        const text = redact(thought);
        thought = "";
        lastSent = Date.now();
        await input.onModelReasoning(text);
      }
      if (!pending || !input.onModelText) return;
      const text = pending;
      pending = "";
      lastSent = Date.now();
      await input.onModelText(text);
    };
    const result = await input.provider.chat(
      input.messages,
      input.tools,
      input.apiKey,
      input.model,
      input.baseUrl,
      {
        reasoningEffort: input.reasoningEffort,
        signal: input.signal,
        onText: input.onModelText ? async (delta) => {
          answerStarted ??= Date.now();
          pending += delta;
          if (Date.now() - lastSent >= 100 || pending.length >= 2048) await flush();
        } : undefined,
        onReasoning: input.onModelText ? async (delta) => {
          thoughtStarted ??= Date.now();
          thought += delta;
          if (Date.now() - lastSent >= 100 || thought.length >= 2048) await flush();
        } : undefined,
      },
    );
    await flush();
    if (result.reasoning?.trim()) {
      emit(input, {
        type: "reasoning",
        text: clip(result.reasoning, 12_000),
        // Timing is only known when the reasoning actually streamed.
        ...(thoughtStarted ? { durationMs: (answerStarted ?? Date.now()) - thoughtStarted } : {}),
      });
    }
    const reported = result.usage?.source === "provider" && result.usage.inputTokens !== undefined;
    emit(input, {
      type: "usage",
      usage: {
        model: input.model,
        inputTokens: reported
          ? result.usage!.inputTokens!
          : estimateTokens(JSON.stringify(input.messages) + JSON.stringify(input.tools)),
        outputTokens: reported
          ? (result.usage!.outputTokens ?? 0)
          : estimateTokens(result.content + (result.reasoning ?? "") + JSON.stringify(result.toolCalls)),
        ...(result.usage?.reasoningTokens !== undefined
          ? { reasoningTokens: result.usage.reasoningTokens } : {}),
        estimated: !reported,
        ...(input.contextWindow ? { contextWindow: input.contextWindow } : {}),
      },
    });
    await input.onModelResult?.(result, Date.now() - startedAt);
    return result;
  };

  try {
    let partialContent = "";
    let lastToolSignature = "";
    let repeatedToolBatches = 0;
    let stallRecoveries = 0;
    const recoverTruncatedOutput = async (initial: Awaited<ReturnType<typeof askModel>>) => {
      let current = initial;
      while (current.finishReason === "length") {
        if (current.toolCalls.length) throw new Error("Panggilan tool terpotong dan tidak aman dijalankan.");
        if (!current.content.trim()) throw new Error("Provider menghentikan output tanpa bagian jawaban yang valid.");
        partialContent = mergeContinuedText(partialContent, current.content);
        input.messages.push({ role: "assistant", content: current.content });
        input.messages.push({
          role: "system",
          content: "Lanjutkan tepat dari bagian terakhir jawaban. Jangan ulangi teks yang sudah diberikan.",
        });
        current = await askModel();
      }
      if (current.finishReason === "content_filter") {
        throw new Error("Provider menolak jawaban karena kebijakan konten.");
      }
      return current;
    };
    let result = await recoverTruncatedOutput(await askModel());

    while (
      result.toolCalls.length &&
      (input.continueAfterRoundLimit || rounds < input.maxRounds)
    ) {
      const toolSignature = JSON.stringify(
        result.toolCalls.map((toolCall) => ({ name: toolCall.name, arguments: toolCall.arguments })),
      );
      repeatedToolBatches = toolSignature === lastToolSignature ? repeatedToolBatches + 1 : 1;
      lastToolSignature = toolSignature;
      if (repeatedToolBatches >= (input.stallRepeatLimit ?? 3)) {
        stallRecoveries++;
        if (stallRecoveries > (input.stallRecoveryLimit ?? 3)) {
          throw new Error("Agent dihentikan karena mengulang tool tanpa progres.");
        }
        repeatedToolBatches = 0;
        input.messages.push({
          role: "system",
          content: "Tool dan argumen yang sama berulang tanpa progres. Jangan ulangi operasi itu. Gunakan pendekatan lain dan periksa hasil yang sudah tersedia.",
        });
        result = await recoverTruncatedOutput(await askModel());
        continue;
      }
      if (aborted(input.signal)) {
        emit(input, { type: "cancelled" });
        return {
          content: "Dihentikan.",
          messages: input.messages,
          toolEvents,
          rounds,
          status: "cancelled",
        };
      }

      rounds++;
      input.messages.push({
        role: "assistant",
        content: result.content || "",
        toolCalls: result.toolCalls,
      });

      const clarificationCall = result.toolCalls.find((call) => call.name === input.clarificationToolName);
      for (const call of clarificationCall ? [clarificationCall] : result.toolCalls) {
        if (aborted(input.signal)) {
          emit(input, { type: "cancelled" });
          return {
            content: "Dihentikan.",
            messages: input.messages,
            toolEvents,
            rounds,
            status: "cancelled",
          };
        }

        toolEvents.push({ name: call.name, status: "running" });
        const args = redactArgs(call.name, call.arguments);
        emit(input, {
          type: "tool_started",
          toolName: call.name,
          toolCallId: call.id,
          detail: clip(describeToolCall(call.name, call.arguments), 500),
          ...(args ? { args } : {}),
        });
        let output: string;
        let failed = false;
        let stack: string | undefined;
        const calledAt = Date.now();
        try {
          output = await input.runTool(call);
        } catch (error) {
          failed = true;
          stack = errorStack(error);
          output = JSON.stringify({
            ok: false,
            error: {
              code: "backend_error",
              message: error instanceof Error ? error.message : String(error),
            },
          });
        }

        const clarification = (() => {
          try {
            const error = JSON.parse(output).error;
            if (error?.code !== "clarification_required" || typeof error.message !== "string") return undefined;
            const value = error.clarification;
            const rawOptions: unknown[] = Array.isArray(value?.options) ? value.options : [];
            const seenOptions = new Set<string>();
            const options = rawOptions.flatMap((rawOption) => {
              const option = typeof rawOption === "string"
                ? { label: rawOption }
                : rawOption && typeof rawOption === "object" && !Array.isArray(rawOption)
                  ? rawOption as Record<string, unknown>
                  : null;
              const label = typeof option?.label === "string" ? option.label.trim().slice(0, 160) : "";
              const key = label.toLocaleLowerCase();
              if (!label || seenOptions.has(key)) return [];
              seenOptions.add(key);
              const description = typeof option?.description === "string"
                ? option.description.trim().slice(0, 240)
                : "";
              return [{ label, ...(description ? { description } : {}) }];
            }).slice(0, 6);
            return {
              question: typeof value?.question === "string" && value.question.trim()
                ? value.question.trim().slice(0, 1000)
                : error.message.slice(0, 1000),
              options,
              allowCustom: value?.allowCustom !== false,
            };
          } catch {
            return undefined;
          }
        })();
        const status = (() => {
          if (clarification) return "done";
          if (failed) return "failed";
          try {
            const result = JSON.parse(output);
            if (result.error?.code === "approval_required") return "approval_required";
            return result.ok === false ? "failed" : "done";
          } catch {
            return builtinFailed(call.name, output) ? "failed" : "done";
          }
        })();
        toolEvents[toolEvents.length - 1] = { name: call.name, status };
        const awaitingShell = call.name === "run_shell_command" && !failed && !builtinFailed(call.name, output);
        const sources = status === "done" ? parseSources(call.name, output) : [];
        const commit = status === "done" ? commitFromOutput(call.name, output) : undefined;
        const summary = clarification ? {} : summarizeToolOutput(output);
        emit(input, {
          type: "tool_finished",
          toolName: call.name,
          toolCallId: call.id,
          status: awaitingShell ? "approval_required" : status,
          ...(summary.output ? { output: summary.output } : {}),
          ...(summary.exitCode !== undefined ? { exitCode: summary.exitCode } : {}),
          durationMs: summary.durationMs ?? Date.now() - calledAt,
          ...(summary.error ? { error: summary.error } : {}),
          ...(stack ? { stack } : {}),
          ...(sources.length ? { sources } : {}),
          ...(commit ? { commit } : {}),
        });
        input.messages.push({
          role: "tool",
          content: output,
          toolCallId: call.id,
          name: call.name,
        });
        if (clarification) {
          emit(input, {
            type: "clarification",
            toolCallId: call.id,
            clarification: { ...clarification, status: "pending" },
          });
          await input.onRoundComplete?.(input.messages, rounds);
          emit(input, { type: "waiting_input" });
          return {
            content: clarification.question,
            messages: input.messages,
            toolEvents,
            rounds,
            status: "waiting_input",
            clarification: true,
          };
        }
      }

      await input.onRoundComplete?.(input.messages, rounds);

      if (aborted(input.signal)) {
        emit(input, { type: "cancelled" });
        return {
          content: "Dihentikan.",
          messages: input.messages,
          toolEvents,
          rounds,
          status: "cancelled",
        };
      }

      if (
        input.pauseForApproval &&
        toolEvents.some((event) => event.status === "approval_required")
      ) {
        return {
          content: "Periksa operasi di atas untuk melanjutkan.",
          messages: input.messages,
          toolEvents,
          rounds,
          status: "waiting",
        };
      }
      result = await recoverTruncatedOutput(await askModel());
    }

    if (
      !aborted(input.signal) &&
      (result.toolCalls.length > 0 || (!result.content.trim() && !partialContent.trim()))
    ) {
      throw new Error(
        result.toolCalls.length > 0
          ? "Agent belum menyelesaikan tool call yang tertunda."
          : "Provider mengembalikan jawaban kosong.",
      );
    }
    const content = aborted(input.signal)
      ? "Dihentikan."
      : mergeContinuedText(partialContent, result.content);
    const status = aborted(input.signal) ? "cancelled" : "completed";
    emit(input, { type: status });
    return { content, messages: input.messages, toolEvents, rounds, status };
  } catch (error) {
    if (aborted(input.signal)) {
      emit(input, { type: "cancelled" });
      return { content: "Dihentikan.", messages: input.messages, toolEvents, rounds, status: "cancelled" };
    }
    const message = error instanceof Error ? error.message : String(error);
    const stack = errorStack(error);
    emit(input, { type: "failed", error: clip(message, 2000), ...(stack ? { stack } : {}) });
    return {
      content: "Coding agent gagal dijalankan.",
      messages: input.messages,
      toolEvents,
      rounds,
      status: "failed",
      error: message,
    };
  }
}
