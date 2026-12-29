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
  content: string;
  toolCalls: ToolCall[];
  finishReason?: string | null;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
    source: "provider" | "estimated";
  };
}
export type ReasoningEffort = "auto" | "none" | "low" | "medium" | "high" | "max";

export function supportedReasoningEfforts(provider: string, model: string, baseUrl?: string): ReasoningEffort[] {
  const endpoint = baseUrl?.replace(/\/+$/, "");
  const openAI = provider === "openai" || provider === "custom";
  if (openAI && endpoint?.startsWith("https://api.cloudflare.com/client/v4/accounts/") && /^@cf\/deepseek-ai\/deepseek-v4/.test(model)) {
    return ["auto", "none", "low", "high", "max"];
  }
  if (!openAI || (endpoint && endpoint !== "https://api.openai.com/v1")) return ["auto"];
  const compatible = /^(?:gpt-5(?:-mini|-nano|\.[124](?:-mini|-nano)?|\.5)?|o3(?:-mini)?|o4-mini)(?:-\d{4}-\d{2}-\d{2})?$/;
  return compatible.test(model) ? ["auto", "low", "medium", "high"] : ["auto"];
}

export type LLMRequestOptions = {
  reasoningEffort?: ReasoningEffort;
  signal?: AbortSignal;
  onText?: (delta: string) => void | Promise<void>;
};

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
        ...(effort && effort !== "auto" && supportedReasoningEfforts("openai", model, baseUrl).includes(effort)
          ? { reasoning_effort: effort } : {}),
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
      if (options?.onText && [400, 422, 501].includes(res.status) &&
        /(?:stream(?:ing)?.{0,40}(?:unsupported|not supported|not available)|(?:unsupported|does not support).{0,40}stream)/i.test(error)) {
        return this.chat(messages, tools, apiKey, model, baseUrl, { signal: options.signal, reasoningEffort: options.reasoningEffort });
      }
      throw new Error(`Provider error ${res.status}: ${error}`);
    }
    if (options?.onText && res.body && res.headers.get("content-type")?.includes("text/event-stream")) {
      return readChatStream(res.body, options.onText);
    }
    const data: any = await res.json();
    const choice = data.choices?.[0] ?? {};
    const msg = choice.message ?? {};
    return {
      content: msg.content ?? "",
      toolCalls: (msg.tool_calls ?? []).map((tc: any) => ({
        id: tc.id,
        name: tc.function.name,
        arguments: parseToolArguments(tc.function.arguments),
      })),
      finishReason: choice.finish_reason ?? null,
      usage: data.usage
        ? {
            inputTokens: data.usage.prompt_tokens,
            outputTokens: data.usage.completion_tokens,
            totalTokens: data.usage.total_tokens,
            source: "provider" as const,
          }
        : undefined,
    };
  }
}

async function readChatStream(body: ReadableStream<Uint8Array>, onText: NonNullable<LLMRequestOptions["onText"]>): Promise<LLMResult> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const tools = new Map<number, { id: string; name: string; arguments: string }>();
  let content = "";
  let buffer = "";
  let finishReason: string | null = null;
  let usage: LLMResult["usage"];
  let doneMarker = false;

  const receive = async (event: string) => {
    const data = event.split(/\r?\n/).filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).replace(/^ /, "")).join("\n");
    if (!data) return;
    if (data === "[DONE]") {
      doneMarker = true;
      return;
    }
    const chunk = JSON.parse(data);
    if (chunk.error) throw new Error("Provider menghentikan stream jawaban.");
    if (chunk.usage) {
      usage = {
        inputTokens: chunk.usage.prompt_tokens,
        outputTokens: chunk.usage.completion_tokens,
        totalTokens: chunk.usage.total_tokens,
        source: "provider",
      };
    }
    const choice = chunk.choices?.find((item: { index?: number }) => (item.index ?? 0) === 0);
    if (!choice) return;
    if (choice.finish_reason) finishReason = choice.finish_reason;
    const delta = choice.delta;
    if (typeof delta?.content === "string" && delta.content) {
      content += delta.content;
      await onText(delta.content);
    }
    for (const call of delta?.tool_calls ?? []) {
      if (!Number.isInteger(call.index) || call.index < 0) throw new Error("Indeks tool pada stream tidak valid.");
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
  if (finishReason === "content_filter") return { content, toolCalls: [], finishReason, usage };
  if (finishReason === "length") return { content, toolCalls: [], finishReason, usage };
  const toolCalls = [...tools.entries()].sort(([a], [b]) => a - b).map(([, call]) => {
    if (!call.id || !call.name) throw new Error("Panggilan tool pada stream tidak lengkap.");
    const args = JSON.parse(call.arguments || "{}");
    if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error("Argumen tool pada stream tidak valid.");
    return { id: call.id, name: call.name, arguments: args };
  });
  return { content, toolCalls, finishReason, usage };
}
function parseToolArguments(value: string): Record<string, unknown> {
  const parsed = JSON.parse(value || "{}");
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Argumen tool dari provider tidak valid.");
  }
  return parsed as Record<string, unknown>;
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
