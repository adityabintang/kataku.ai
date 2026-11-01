import type { LLMMessage, LLMProvider, ToolCall, ToolDef } from "../llm";
import { stripTerminalControls } from "../terminal";

export type CodingRunStatus = "running" | "completed" | "cancelled" | "failed";

export interface CodingRunEvent {
  type: "started" | "tool_started" | "tool_finished" | "completed" | "cancelled" | "failed";
  toolName?: string;
  toolCallId?: string;
  status?: string;
  detail?: string;
  output?: string;
  exitCode?: number;
  durationMs?: number;
  error?: string;
  at: string;
}

const SECRET_PATTERNS: RegExp[] = [
  /gh[pousr]_[A-Za-z0-9_]{20,}/g,
  /github_pat_[A-Za-z0-9_]{20,}/g,
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /(authorization\s*:\s*)(?:bearer|basic)\s+\S+/gi,
  /((?:api[_-]?key|token|password|secret)\s*[:=]\s*)\S+/gi,
];

export function redactRunText(value: string): string {
  let out = stripTerminalControls(value);
  for (const pattern of SECRET_PATTERNS) out = out.replace(pattern, "$1[disembunyikan]");
  return out;
}

function clip(value: string, max = 4000): string {
  const text = redactRunText(value);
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
    if (typeof parsed.stdout === "string" && parsed.stdout.trim()) {
      return {
        output: clip(parsed.stdout),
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
  maxRounds: number;
  signal?: AbortSignal;
  runTool: (call: ToolCall) => Promise<string>;
  onEvent?: (event: CodingRunEvent) => void;
}

export interface CodingAgentLoopResult {
  content: string;
  messages: LLMMessage[];
  toolEvents: { name: string; status: string }[];
  rounds: number;
  status: Exclude<CodingRunStatus, "running">;
  error?: string;
}

function emit(input: CodingAgentLoopInput, event: Omit<CodingRunEvent, "at">): void {
  input.onEvent?.({ ...event, at: new Date().toISOString() });
}

function aborted(signal?: AbortSignal): boolean {
  return signal?.aborted === true;
}

export async function runCodingAgentLoop(
  input: CodingAgentLoopInput,
): Promise<CodingAgentLoopResult> {
  const toolEvents: { name: string; status: string }[] = [];
  let rounds = 0;
  emit(input, { type: "started" });

  try {
    let result = await input.provider.chat(
      input.messages,
      input.tools,
      input.apiKey,
      input.model,
      input.baseUrl,
    );

    while (result.toolCalls.length && rounds < input.maxRounds) {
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

      for (const call of result.toolCalls) {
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
        emit(input, {
          type: "tool_started",
          toolName: call.name,
          toolCallId: call.id,
          detail: describeToolCall(call.name, call.arguments),
        });
        let output: string;
        let failed = false;
        try {
          output = await input.runTool(call);
        } catch (error) {
          failed = true;
          output = JSON.stringify({
            ok: false,
            error: {
              code: "backend_error",
              message: error instanceof Error ? error.message : String(error),
            },
          });
        }

        const status = (() => {
          if (failed) return "failed";
          try {
            return JSON.parse(output).error?.code === "approval_required"
              ? "approval_required"
              : "done";
          } catch {
            return "done";
          }
        })();
        toolEvents[toolEvents.length - 1] = { name: call.name, status };
        const summary = summarizeToolOutput(output);
        emit(input, {
          type: "tool_finished",
          toolName: call.name,
          toolCallId: call.id,
          status,
          ...(summary.output ? { output: summary.output } : {}),
          ...(summary.exitCode !== undefined ? { exitCode: summary.exitCode } : {}),
          ...(summary.durationMs !== undefined ? { durationMs: summary.durationMs } : {}),
          ...(summary.error ? { error: summary.error } : {}),
        });
        input.messages.push({ role: "tool", content: output, toolCallId: call.id, name: call.name });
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

      result = await input.provider.chat(
        input.messages,
        input.tools,
        input.apiKey,
        input.model,
        input.baseUrl,
      );
    }

    const content =
      aborted(input.signal)
        ? "Dihentikan."
        : result.content || "Belum ada jawaban dari model. Coba kirim lagi.";
    const status = aborted(input.signal) ? "cancelled" : "completed";
    emit(input, { type: status });
    return { content, messages: input.messages, toolEvents, rounds, status };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    emit(input, { type: "failed", error: message });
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
