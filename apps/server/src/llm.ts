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
}
export interface LLMProvider {
  chat(
    messages: LLMMessage[],
    tools: ToolDef[],
    apiKey: string,
    model: string,
    baseUrl?: string,
  ): Promise<LLMResult>;
}

class OpenAIProvider implements LLMProvider {
  async chat(
    messages: LLMMessage[],
    tools: ToolDef[],
    apiKey: string,
    model: string,
    baseUrl?: string,
  ): Promise<LLMResult> {
    const endpoint = `${(baseUrl ?? "https://api.openai.com/v1").replace(/\/+$/, "")}/chat/completions`;
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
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
    if (!res.ok) throw new Error(`Provider error ${res.status}: ${await res.text()}`);
    const data: any = await res.json();
    const msg = data.choices?.[0]?.message ?? {};
    return {
      content: msg.content ?? "",
      toolCalls: (msg.tool_calls ?? []).map((tc: any) => ({
        id: tc.id,
        name: tc.function.name,
        arguments: safeJson(tc.function.arguments),
      })),
    };
  }
}
function safeJson(s: string) {
  try {
    return JSON.parse(s ?? "{}");
  } catch {
    return {};
  }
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
