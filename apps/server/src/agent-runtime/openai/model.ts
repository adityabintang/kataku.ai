import {
  Usage,
  protocol,
  type Model,
  type ModelRequest,
  type ModelResponse,
  type StreamEvent,
} from "@openai/agents";
import type {
  LLMProvider,
  LLMMessage,
  LLMRequestOptions,
  LLMResult,
  ReasoningEffort,
  ToolDef,
} from "../../llm";
import { estimateTokens } from "../context";
import { internalToolMarkup } from "../../markdown";
import { fromSdkMessages } from "./messages";
import { mergeContinuedText } from "../../coding/agent-run";
import { planContextSummary, projectModelContext } from "./context";

export interface KatakuModelOptions {
  provider: LLMProvider;
  apiKey: string;
  model: string;
  baseUrl?: string;
  reasoningEffort?: ReasoningEffort;
  contextWindow?: number;
  summaryProvider?: LLMProvider;
  canSummarize?: () => boolean;
  beforeRequest?: () => Promise<void>;
  prepareResult?: (result: LLMResult) => LLMResult;
  onResult?: (result: LLMResult, durationMs: number) => Promise<void>;
}

/** Per-run model instance. No SDK/OpenAI transport, ambient key or provider fallback is used. */
export class KatakuModel implements Model {
  #options: KatakuModelOptions;

  constructor(options: KatakuModelOptions) {
    this.#options = { ...options };
  }

  private async request(
    request: ModelRequest,
    callbacks: Pick<LLMRequestOptions, "onText" | "onReasoning"> = {},
  ) {
    request.signal?.throwIfAborted();
    let messages = fromSdkMessages(request.input);
    if (request.systemInstructions)
      messages.unshift({ role: "system", content: request.systemInstructions });
    const tools: ToolDef[] = request.tools.map((tool) => {
      if (tool.type !== "function") throw new Error(`Unsupported SDK tool type: ${tool.type}`);
      return { name: tool.name, description: tool.description, parameters: tool.parameters };
    });
    const started = Date.now();
    const options = this.#options;
    const replaying = options.canSummarize?.() === false;
    if (!replaying) messages = projectModelContext(messages, tools, options.contextWindow);
    await options.beforeRequest?.();
    const summaryPlan = replaying
      ? undefined
      : planContextSummary(messages, tools, options.contextWindow);
    let summaryUsage: NonNullable<LLMResult["usage"]> | undefined;
    if (summaryPlan) {
      const summary = await (options.summaryProvider ?? options.provider).chat(
        summaryPlan.request,
        [],
        options.apiKey,
        options.model,
        options.baseUrl,
        { signal: request.signal, reasoningEffort: options.reasoningEffort },
      );
      request.signal?.throwIfAborted();
      if (
        summary.toolCalls.length ||
        summary.finishReason === "length" ||
        summary.finishReason === "content_filter"
      )
        throw new Error("Context summary did not return a complete text response");
      summaryUsage = account(summary, summaryPlan.request, []);
      messages = summaryPlan.apply(summary.content);
    }
    const browserTurn = messages.slice(messages.map((m) => m.role).lastIndexOf("user") + 1)
      .some((m) => m.role === "tool" && m.name === "computer_use");
    let rawResult = await options.provider.chat(
      messages,
      tools,
      options.apiKey,
      options.model,
      options.baseUrl,
      {
        ...callbacks,
        // Hold browser answers until validated, including split markup tokens.
        ...(browserTurn ? { onText: undefined } : {}),
        signal: request.signal,
        reasoningEffort: options.reasoningEffort,
      },
    );
    const continuationMessages: LLMMessage[] = structuredClone(messages);
    let sentMessages = messages;
    let partial = "";
    let partialReasoning = "";
    let continuationCount = 0;
    const continuationUsage: NonNullable<LLMResult["usage"]>[] = summaryUsage ? [summaryUsage] : [];
    function account(result: LLMResult, requestMessages: LLMMessage[], requestTools: ToolDef[]) {
      const reported =
        result.usage?.source === "provider" && result.usage.inputTokens !== undefined;
      const inputTokens = reported
        ? result.usage!.inputTokens!
        : estimateTokens(JSON.stringify(requestMessages) + JSON.stringify(requestTools));
      const outputTokens = reported
        ? (result.usage!.outputTokens ?? 0)
        : estimateTokens(
            result.content + (result.reasoning ?? "") + JSON.stringify(result.toolCalls),
          );
      return {
        inputTokens,
        outputTokens,
        totalTokens: reported
          ? (result.usage!.totalTokens ?? inputTokens + outputTokens)
          : inputTokens + outputTokens,
        reasoningTokens: result.usage?.reasoningTokens ?? 0,
        source: reported ? ("provider" as const) : ("estimated" as const),
      };
    }
    while (rawResult.finishReason === "length") {
      if (rawResult.toolCalls.length || !rawResult.content.trim())
        throw new Error("Provider output truncated with incomplete tool call or empty text");
      if (continuationCount >= 3) throw new Error("Provider text continuation limit reached");
      continuationUsage.push(account(rawResult, sentMessages, continuationCount ? [] : tools));
      partial = mergeContinuedText(partial, rawResult.content);
      partialReasoning = mergeContinuedText(partialReasoning, rawResult.reasoning ?? "");
      continuationMessages.push(
        { role: "assistant", content: rawResult.content },
        {
          role: "system",
          content:
            "Lanjutkan tepat dari bagian terakhir jawaban. Jangan ulangi teks yang sudah diberikan. Gunakan hasil yang tersedia untuk menyelesaikan jawaban.",
        },
      );
      request.signal?.throwIfAborted();
      continuationCount++;
      sentMessages = projectModelContext(continuationMessages, [], options.contextWindow);
      rawResult = await options.provider.chat(
        sentMessages,
        [],
        options.apiKey,
        options.model,
        options.baseUrl,
        { signal: request.signal, reasoningEffort: options.reasoningEffort },
      );
    }
    if (browserTurn && !rawResult.replayed && internalToolMarkup.test(partial + rawResult.content)) {
      if (rawResult.toolCalls.length) {
        rawResult = { ...rawResult, content: "" };
      } else {
        request.signal?.throwIfAborted();
        continuationUsage.push(account(rawResult, sentMessages, continuationCount ? [] : tools));
        sentMessages = [...messages, {
          role: "system",
          content: "Answer the user's original question directly in plain Markdown using the verified browser results. Include the final source URL. No tool calls, DSML, planning or task lists. State any missing evidence.",
        }];
        rawResult = await options.provider.chat(sentMessages, [], options.apiKey, options.model,
          options.baseUrl, { signal: request.signal, reasoningEffort: options.reasoningEffort });
        if (rawResult.toolCalls.length || internalToolMarkup.test(rawResult.content) || !rawResult.content.trim())
          throw new Error("Model gagal merangkum hasil browser. Coba lagi menggunakan sumber yang tersedia.");
        continuationCount++;
      }
      partial = "";
    }
    if (continuationCount || summaryUsage) {
      if (continuationCount && rawResult.toolCalls.length)
        throw new Error("Provider returned tools during text continuation");
      continuationUsage.push(account(rawResult, sentMessages, continuationCount ? [] : tools));
      rawResult = {
        ...rawResult,
        content: mergeContinuedText(partial, rawResult.content),
        reasoning: mergeContinuedText(partialReasoning, rawResult.reasoning ?? ""),
        usage: {
          inputTokens: continuationUsage.reduce((sum, usage) => sum + (usage.inputTokens ?? 0), 0),
          outputTokens: continuationUsage.reduce(
            (sum, usage) => sum + (usage.outputTokens ?? 0),
            0,
          ),
          totalTokens: continuationUsage.reduce((sum, usage) => sum + (usage.totalTokens ?? 0), 0),
          reasoningTokens: continuationUsage.reduce(
            (sum, usage) => sum + (usage.reasoningTokens ?? 0),
            0,
          ),
          source: continuationUsage.every((usage) => usage.source === "provider")
            ? "provider"
            : "estimated",
        },
      };
    }
    request.signal?.throwIfAborted();
    // A malformed/truncated call must never reach SDK tool dispatch.
    if (rawResult.finishReason === "length")
      throw new Error("Provider output truncated (finish_reason=length)");
    if (rawResult.finishReason === "content_filter")
      throw new Error("Provider content_filter refusal");
    const callIds = new Set<string>();
    for (const call of rawResult.toolCalls) {
      if (
        !call.id ||
        callIds.has(call.id) ||
        !call.name ||
        !call.arguments ||
        typeof call.arguments !== "object" ||
        Array.isArray(call.arguments)
      ) {
        throw new Error("Provider returned invalid tool call arguments or identity");
      }
      callIds.add(call.id);
    }
    const result = options.prepareResult?.(rawResult) ?? rawResult;
    if (!result.content.trim() && !result.toolCalls.length)
      throw new Error("Provider returned an empty response");
    const usage = result.usage;
    const reported = usage?.source === "provider" && usage.inputTokens !== undefined;
    const accounted = reported || continuationCount > 0 || Boolean(summaryUsage);
    const inputTokens = accounted
      ? usage!.inputTokens!
      : estimateTokens(JSON.stringify(messages) + JSON.stringify(tools));
    const outputTokens = accounted
      ? (usage!.outputTokens ?? 0)
      : estimateTokens(
          result.content + (result.reasoning ?? "") + JSON.stringify(result.toolCalls),
        );
    const normalized: LLMResult = {
      ...result,
      usage: {
        inputTokens,
        outputTokens,
        totalTokens:
          accounted && usage?.totalTokens !== undefined
            ? usage.totalTokens
            : inputTokens + outputTokens,
        ...(usage?.reasoningTokens !== undefined ? { reasoningTokens: usage.reasoningTokens } : {}),
        source: reported ? "provider" : "estimated",
      },
    };
    await options.onResult?.(normalized, Date.now() - started);
    const response: ModelResponse = {
      usage: new Usage({
        requests: result.replayed ? 0 : 1 + continuationCount + (summaryUsage ? 1 : 0),
        inputTokens: result.replayed ? 0 : inputTokens,
        outputTokens: result.replayed ? 0 : outputTokens,
        totalTokens: result.replayed ? 0 : normalized.usage!.totalTokens,
        outputTokensDetails:
          result.replayed || usage?.reasoningTokens === undefined
            ? []
            : [{ reasoningTokens: usage.reasoningTokens }],
      }),
      output: [],
      providerData: {
        usageSource: normalized.usage!.source,
        finishReason: result.finishReason ?? null,
      },
    };
    if (result.reasoning)
      response.output.push({
        type: "reasoning",
        content: [{ type: "input_text", text: result.reasoning }],
      });
    if (result.content)
      response.output.push({
        type: "message",
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text: result.content }],
      });
    for (const call of result.toolCalls)
      response.output.push({
        type: "function_call",
        callId: call.id,
        name: call.name,
        arguments: JSON.stringify(call.arguments),
      });
    if (!response.output.length) throw new Error("Provider returned an empty response");
    return { response, result };
  }

  async getResponse(request: ModelRequest): Promise<ModelResponse> {
    return (await this.request(request)).response;
  }

  async *getStreamedResponse(request: ModelRequest): AsyncIterable<StreamEvent> {
    const controller = new AbortController();
    const signal = request.signal
      ? AbortSignal.any([request.signal, controller.signal])
      : controller.signal;
    const pending: { event: StreamEvent; consumed: () => void }[] = [];
    let notify: (() => void) | undefined;
    let finished = false;
    let failure: unknown;
    let emittedText = "";
    let emittedReasoning = "";
    const enqueue = async (event: StreamEvent) => {
      signal.throwIfAborted();
      await new Promise<void>((resolve) => {
        pending.push({ event, consumed: resolve });
        notify?.();
      });
      signal.throwIfAborted();
    };
    yield { type: "response_started" };
    const producing = (async () => {
      try {
        const { response, result } = await this.request(
          { ...request, signal },
          {
            onText: async (delta) => {
              emittedText += delta;
              await enqueue({ type: "output_text_delta", delta });
            },
            onReasoning: async (delta) => {
              emittedReasoning += delta;
              await enqueue({ type: "model", event: { type: "kataku.reasoning_delta", delta } });
            },
          },
        );
        // Non-streaming fallback may return a complete result without invoking callbacks.
        const remainingText = result.content.startsWith(emittedText)
          ? result.content.slice(emittedText.length)
          : "";
        const remainingReasoning = (result.reasoning ?? "").startsWith(emittedReasoning)
          ? (result.reasoning ?? "").slice(emittedReasoning.length)
          : "";
        if (!result.replayed && remainingText)
          await enqueue({ type: "output_text_delta", delta: remainingText });
        if (!result.replayed && remainingReasoning)
          await enqueue({
            type: "model",
            event: { type: "kataku.reasoning_delta", delta: remainingReasoning },
          });
        await enqueue(
          protocol.StreamEventResponseCompleted.parse({
            type: "response_done",
            response: { id: "", ...response },
          }),
        );
      } catch (error) {
        failure = error;
      } finally {
        finished = true;
        notify?.();
      }
    })();
    try {
      while (!finished || pending.length) {
        const next = pending.shift();
        if (next) {
          next.consumed();
          yield next.event;
        } else
          await new Promise<void>((resolve) => {
            notify = resolve;
          });
      }
      if (failure) throw failure;
    } finally {
      controller.abort();
      for (const item of pending.splice(0)) item.consumed();
      await producing;
    }
  }
}
