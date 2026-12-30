export interface LLMMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  toolCallId?: string;
  name?: string;
  toolCalls?: ToolCall[];
}
export interface ToolDef {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}
export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}
export interface LLMResult {
  /** Internal recovery metadata; never forwarded as provider request settings. */
  decisionId?: string;
  replayed?: boolean;
  content: string;
  /** Reasoning text, only when the provider sends it (never inferred). */
  reasoning?: string;
  toolCalls: ToolCall[];
  finishReason?: string | null;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
    reasoningTokens?: number;
    source: "provider" | "estimated";
  };
}
export type ReasoningEffort = "auto" | "none" | "low" | "medium" | "high" | "max";

export function supportedReasoningEfforts(
  provider: string,
  model: string,
  baseUrl?: string,
): ReasoningEffort[] {
  const endpoint = baseUrl?.replace(/\/+$/, "");
  const openAI = provider === "openai" || provider === "custom";
  if (
    openAI &&
    endpoint?.startsWith("https://api.cloudflare.com/client/v4/accounts/") &&
    /^@cf\/deepseek-ai\/deepseek-v4/.test(model)
  ) {
    return ["auto", "none", "low", "high", "max"];
  }
  if (!openAI || (endpoint && endpoint !== "https://api.openai.com/v1")) return ["auto"];
  const compatible =
    /^(?:gpt-5(?:-mini|-nano|\.[124](?:-mini|-nano)?|\.5)?|o3(?:-mini)?|o4-mini)(?:-\d{4}-\d{2}-\d{2})?$/;
  return compatible.test(model) ? ["auto", "low", "medium", "high"] : ["auto"];
}

const officialOpenAI = (provider: string, baseUrl?: string) => {
  const endpoint = baseUrl?.replace(/\/+$/, "");
  return (
    (provider === "openai" || provider === "custom") &&
    (!endpoint || endpoint === "https://api.openai.com/v1")
  );
};

const CONTEXT_WINDOWS: [RegExp, number][] = [
  [/^gpt-4o(?:-mini)?$/, 128_000],
  [/^gpt-4\.1(?:-mini|-nano)?$/, 1_047_576],
  [/^gpt-5(?:\.[12])?(?:-mini|-nano)?$/, 400_000],
  [/^(?:o3|o3-mini|o4-mini)$/, 200_000],
];

/** Published window of a model on the official OpenAI API. Unknown models return undefined. */
export function contextWindowFor(
  provider: string,
  model: string,
  baseUrl?: string,
): number | undefined {
  if (!officialOpenAI(provider, baseUrl)) return undefined;
  const id = model.replace(/-\d{4}-\d{2}-\d{2}$/, "");
  return CONTEXT_WINDOWS.find(([pattern]) => pattern.test(id))?.[1];
}

export type LLMRequestOptions = {
  reasoningEffort?: ReasoningEffort;
  signal?: AbortSignal;
  onText?: (delta: string) => void | Promise<void>;
  onReasoning?: (delta: string) => void | Promise<void>;
};

/** DeepSeek, Cloudflare and vLLM use `reasoning_content`; OpenRouter uses `reasoning`. */
function reasoningText(message: any): string {
  const value = message?.reasoning_content ?? message?.reasoning;
  return typeof value === "string" ? value : "";
}

function readUsage(usage: any): LLMResult["usage"] {
  if (!usage) return undefined;
  const reasoningTokens = usage.completion_tokens_details?.reasoning_tokens;
  return {
    inputTokens: usage.prompt_tokens,
    outputTokens: usage.completion_tokens,
    totalTokens: usage.total_tokens,
    ...(typeof reasoningTokens === "number" ? { reasoningTokens } : {}),
    source: "provider",
  };
}

export interface LLMProvider {
  chat(
    messages: LLMMessage[],
    tools: ToolDef[],
    apiKey: string,
    model: string,
    baseUrl?: string,
    options?: LLMRequestOptions,
  ): Promise<LLMResult>;
}

class OpenAIProvider implements LLMProvider {
  async chat(
    messages: LLMMessage[],
    tools: ToolDef[],
    apiKey: string,
    model: string,
    baseUrl?: string,
    options?: LLMRequestOptions,
  ): Promise<LLMResult> {
    const endpoint = `${(baseUrl || "https://api.openai.com/v1").replace(/\/+$/, "")}/chat/completions`;
    const effort = options?.reasoningEffort;
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      signal: options?.signal,
      body: JSON.stringify({
        model,
        ...(options?.onText ? { stream: true } : {}),
        // Only the official API is known to accept this; it adds token usage to the stream.
        ...(options?.onText && officialOpenAI("openai", baseUrl)
          ? { stream_options: { include_usage: true } }
          : {}),
        ...(effort &&
        effort !== "auto" &&
        supportedReasoningEfforts("openai", model, baseUrl).includes(effort)
          ? { reasoning_effort: effort }
          : {}),
        messages: messages.map((m) => ({
          role: m.role,
          content: m.content,
          ...(m.toolCallId ? { tool_call_id: m.toolCallId } : {}),
          ...(m.name ? { name: m.name } : {}),
          ...(m.toolCalls?.length
            ? {
                tool_calls: m.toolCalls.map((tc) => ({
                  id: tc.id,
                  type: "function",
                  function: { name: tc.name, arguments: JSON.stringify(tc.arguments ?? {}) },
                })),
              }
            : {}),
        })),
        tools: tools.length
          ? tools.map((t) => ({
              type: "function",
              function: { name: t.name, description: t.description, parameters: t.parameters },
            }))
          : undefined,
      }),
    });
    if (!res.ok) {
      const error = await res.text();
      if (
        options?.onText &&
        [400, 422, 501].includes(res.status) &&
        /(?:stream(?:ing)?.{0,40}(?:unsupported|not supported|not available)|(?:unsupported|does not support).{0,40}stream)/i.test(
          error,
        )
      ) {
        return this.chat(messages, tools, apiKey, model, baseUrl, {
          signal: options.signal,
          reasoningEffort: options.reasoningEffort,
        });
      }
      throw new Error(`Provider error ${res.status}: ${error}`);
    }
    if (
      options?.onText &&
      res.body &&
      res.headers.get("content-type")?.includes("text/event-stream")
    ) {
      return readChatStream(res.body, options.onText, options.onReasoning);
    }
    const data: any = await res.json();
    const choice = data.choices?.[0] ?? {};
    const msg = choice.message ?? {};
    if (msg.content != null && typeof msg.content !== "string") {
      throw new Error("Respons provider memiliki content yang tidak valid.");
    }
    const reasoning = reasoningText(msg);
    return {
      content: msg.content ?? "",
      ...(reasoning ? { reasoning } : {}),
      toolCalls: parseToolCalls(msg.tool_calls),
      finishReason: choice.finish_reason ?? null,
      usage: readUsage(data.usage),
    };
  }
}

async function readChatStream(
  body: ReadableStream<Uint8Array>,
  onText: NonNullable<LLMRequestOptions["onText"]>,
  onReasoning?: LLMRequestOptions["onReasoning"],
): Promise<LLMResult> {
  let reasoning = "";
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const tools = new Map<number, { id: string; name: string; arguments: string }>();
  let content = "";
  let buffer = "";
  let finishReason: string | null = null;
  let usage: LLMResult["usage"];
  let doneMarker = false;

  const receive = async (event: string) => {
    const data = event
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).replace(/^ /, ""))
      .join("\n");
    if (!data) return;
    if (data === "[DONE]") {
      doneMarker = true;
      return;
    }
    let chunk: any;
    try {
      chunk = JSON.parse(data);
    } catch {
      throw new Error("Provider mengirim event stream JSON yang tidak valid.");
    }
    if (chunk.error) throw new Error("Provider menghentikan stream jawaban.");
    if (chunk.usage) usage = readUsage(chunk.usage);
    const choice = chunk.choices?.find((item: { index?: number }) => (item.index ?? 0) === 0);
    if (!choice) return;
    if (choice.finish_reason) finishReason = choice.finish_reason;
    const delta = choice.delta;
    const thought = reasoningText(delta);
    if (thought) {
      reasoning += thought;
      await onReasoning?.(thought);
    }
    if (typeof delta?.content === "string" && delta.content) {
      content += delta.content;
      await onText(delta.content);
    }
    for (const call of delta?.tool_calls ?? []) {
      if (!Number.isInteger(call.index) || call.index < 0)
        throw new Error("Indeks tool pada stream tidak valid.");
      const tool = tools.get(call.index) ?? { id: "", name: "", arguments: "" };
      tool.id ||= call.id ?? "";
      tool.name += call.function?.name ?? "";
      tool.arguments += call.function?.arguments ?? "";
      tools.set(call.index, tool);
    }
  };

  try {
    while (!doneMarker) {
      const chunk = await reader.read();
      if (chunk.done) {
        buffer += decoder.decode();
        break;
      }
      buffer += decoder.decode(chunk.value, { stream: true });
      const events = buffer.split(/\r?\n\r?\n/);
      buffer = events.pop() ?? "";
      for (const event of events) {
        await receive(event);
        if (doneMarker) break;
      }
    }
    if (!doneMarker && buffer.trim()) await receive(buffer);
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }

  if (!doneMarker && !finishReason) throw new Error("Stream jawaban berakhir sebelum selesai.");
  const thought = reasoning ? { reasoning } : {};
  if (finishReason === "content_filter")
    return { content, ...thought, toolCalls: [], finishReason, usage };
  if (finishReason === "length") return { content, ...thought, toolCalls: [], finishReason, usage };
  const toolCalls = [...tools.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, call]) => {
      if (!call.id || !call.name) throw new Error("Panggilan tool pada stream tidak lengkap.");
      const args = JSON.parse(call.arguments || "{}");
      if (!args || typeof args !== "object" || Array.isArray(args))
        throw new Error("Argumen tool pada stream tidak valid.");
      return { id: call.id, name: call.name, arguments: args };
    });
  return { content, ...thought, toolCalls, finishReason, usage };
}
function parseToolArguments(value: string): Record<string, unknown> {
  const parsed = JSON.parse(value || "{}");
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Argumen tool dari provider tidak valid.");
  }
  return parsed as Record<string, unknown>;
}

function parseToolCalls(value: unknown): ToolCall[] {
  if (value == null) return [];
  if (!Array.isArray(value)) throw new Error("Panggilan tool dari provider tidak valid.");
  return value.map((tc: any) => {
    if (
      typeof tc?.id !== "string" ||
      !tc.id ||
      typeof tc.function?.name !== "string" ||
      !tc.function.name
    ) {
      throw new Error("Panggilan tool dari provider tidak lengkap.");
    }
    return {
      id: tc.id,
      name: tc.function.name,
      arguments: parseToolArguments(tc.function.arguments),
    };
  });
}

export class ProviderRegistry {
  private providers = new Map<string, LLMProvider>([
    ["openai", new OpenAIProvider()],
    ["custom", new OpenAIProvider()],
  ]);
  get(name: string) {
    const p = this.providers.get(name);
    if (!p) throw new Error(`Unknown LLM provider: ${name}`);
    return p;
  }
  register(name: string, p: LLMProvider) {
    this.providers.set(name, p);
  }
}
export const registry = new ProviderRegistry();
