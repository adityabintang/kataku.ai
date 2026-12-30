import type { AgentInputItem } from "@openai/agents";
import type { LLMMessage, ToolCall } from "../../llm";

export function parseCallArguments(raw: string): Record<string, unknown> {
  const value: unknown = JSON.parse(raw);
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Tool arguments must be a JSON object");
  }
  return value as Record<string, unknown>;
}

export function toSdkMessages(messages: readonly LLMMessage[]): AgentInputItem[] {
  const items: AgentInputItem[] = [];
  for (const message of messages) {
    if (message.role === "tool") {
      if (!message.toolCallId || !message.name)
        throw new Error("Tool result is missing its call ID or name");
      items.push({
        type: "function_call_result",
        callId: message.toolCallId,
        name: message.name,
        status: "completed",
        output: message.content,
      });
    } else if (message.role === "assistant") {
      if (message.content || !message.toolCalls?.length) {
        items.push({
          type: "message",
          role: "assistant",
          status: "completed",
          content: [{ type: "output_text", text: message.content }],
        });
      }
      for (const call of message.toolCalls ?? []) {
        items.push({
          type: "function_call",
          callId: call.id,
          name: call.name,
          arguments: JSON.stringify(call.arguments),
        });
      }
    } else {
      items.push({ type: "message", role: message.role, content: message.content });
    }
  }
  return items;
}

/** Reject unsupported modalities/items instead of silently losing context. */
export function fromSdkMessages(input: string | AgentInputItem[]): LLMMessage[] {
  if (typeof input === "string") return [{ role: "user", content: input }];
  const messages: LLMMessage[] = [];
  for (const item of input) {
    if (item.type === "function_call") {
      const call: ToolCall = {
        id: item.callId,
        name: item.name,
        arguments: parseCallArguments(item.arguments),
      };
      const previous = messages.at(-1);
      if (previous?.role === "assistant") (previous.toolCalls ??= []).push(call);
      else messages.push({ role: "assistant", content: "", toolCalls: [call] });
    } else if (item.type === "function_call_result") {
      let content: string;
      if (typeof item.output === "string") content = item.output;
      else if (!Array.isArray(item.output) && item.output.type === "text")
        content = item.output.text;
      else if (
        Array.isArray(item.output) &&
        item.output.every((part) => part.type === "input_text")
      ) {
        content = item.output
          .map((part) => (part.type === "input_text" ? part.text : ""))
          .join("\n");
      } else throw new Error("Unsupported non-text tool result");
      messages.push({ role: "tool", toolCallId: item.callId, name: item.name, content });
    } else if (item.type === "reasoning") {
      // Provider reasoning is presented separately; the existing chat contract has no reasoning history.
      continue;
    } else if ("role" in item && (item.type === "message" || item.type === undefined)) {
      const role = item.role;
      if (role !== "user" && role !== "system" && role !== "assistant")
        throw new Error(`Unsupported message role: ${role}`);
      const content =
        typeof item.content === "string"
          ? item.content
          : item.content
              .map((part) => {
                if (part.type === "input_text" || part.type === "output_text") return part.text;
                throw new Error(`Unsupported message content: ${part.type}`);
              })
              .join("");
      messages.push({ role, content });
    } else throw new Error(`Unsupported SDK input item: ${item.type}`);
  }
  return messages;
}
