import type { LLMMessage, LLMProvider, LLMResult, ToolDef } from "../../llm";

export type ScriptedResponse = LLMResult | { error: string };

/** Fresh per run: fixtures can be replayed against both runtimes without network access. */
export function scriptedProvider(responses: readonly ScriptedResponse[]) {
  const pending = structuredClone([...responses]);
  const requests: { messages: LLMMessage[]; tools: ToolDef[]; model: string; baseUrl?: string }[] =
    [];
  const provider: LLMProvider = {
    async chat(messages, tools, _apiKey, model, baseUrl, options) {
      options?.signal?.throwIfAborted();
      requests.push(structuredClone({ messages, tools, model, baseUrl }));
      const result = pending.shift();
      if (!result) throw new Error("Scripted provider exhausted: unexpected model request");
      if ("error" in result) throw new Error(result.error);
      if (result.reasoning) await options?.onReasoning?.(result.reasoning);
      if (result.content) await options?.onText?.(result.content);
      return result;
    },
  };
  return { provider, requests, remaining: () => pending.length };
}
