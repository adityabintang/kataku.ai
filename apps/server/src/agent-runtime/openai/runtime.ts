import { Agent } from "@openai/agents";
import type { CodingAgentLoopResult } from "../../coding/agent-run";
import { clipText, errorStack } from "../../coding/activity";
import type { ToolCall } from "../../llm";
import type { AgentRuntime, AgentRuntimeInput, AgentRuntimeResume } from "../runtime";
import {
  canonicalArguments,
  recoveryPauseFrom,
  RunRecoveryPause,
  type RunDecision,
} from "../decisions";
import { KatakuEventAdapter } from "./events";
import { KatakuModel } from "./model";
import { SdkToolProgress } from "./progress";
import { parseCallArguments, toSdkMessages } from "./messages";
import { createSdkRunner } from "./runner";
import { createSdkTools } from "./tools";
import {
  checkpointExecutionContext,
  restoreSdkCheckpoint,
  serializeSdkRunState,
  sdkCheckpointMetadata,
} from "./state";
import { inMemoryHistoryStore, KatakuSession, sessionStoreForAttempt } from "./session";

/** SDK owns the agent/tool loop; Kataku owns dispatch, lifecycle and persistence callbacks. */
export class OpenAIAgentRuntime implements AgentRuntime {
  readonly name = "openai-agents" as const;

  resume(input: AgentRuntimeInput, state: AgentRuntimeResume) {
    return this.run({ ...input, messages: structuredClone(state.messages) });
  }

  async run(input: AgentRuntimeInput): Promise<CodingAgentLoopResult> {
    const history = structuredClone(input.messages);
    const events = new KatakuEventAdapter(input);
    let rounds = input.checkpoint?.round ?? 0;
    let pending = 0;
    let activeDecision: RunDecision | null = null;
    let pause:
      | { status: "waiting" | "waiting_input"; content: string; call?: ToolCall }
      | undefined;
    const base = () => ({ messages: history, rounds, toolEvents: events.toolEvents });
    events.emit({ type: "started" });
    try {
      input.signal?.throwIfAborted();
      if (input.initialToolState) {
        try {
          await input.restoreToolState?.(input.initialToolState);
        } catch (error) {
          if (recoveryPauseFrom(error)) throw error;
          throw new RunRecoveryPause(
            "operation_uncertain",
            "Saved output or workspace context is unavailable; reconcile it before continuing.",
          );
        }
      }
      let replay = (await input.decisionStore?.loadPending()) ?? null;
      if (input.checkpoint?.finalAnswer) {
        const finalAnswer = input.checkpoint.finalAnswer;
        const last = history[history.length - 1];
        if (
          last?.role !== "assistant" ||
          last.content !== finalAnswer ||
          (replay && (replay.result.toolCalls.length > 0 || replay.result.content !== finalAnswer))
        )
          throw new RunRecoveryPause(
            "operation_mismatch",
            "Final answer checkpoint does not match its saved decision.",
          );
        if (replay && input.decisionStore) await input.decisionStore.complete(replay);
        events.emit({ type: "completed" });
        return { ...base(), status: "completed", content: finalAnswer };
      }
      if (replay && input.decisionStore && input.clarificationToolName) {
        const [call] = replay.result.toolCalls;
        const boundary = replay.messages.length;
        const [request, output, answer] = history.slice(boundary);
        if (
          replay.result.toolCalls.length === 1 &&
          call.name === input.clarificationToolName &&
          answer?.role === "user" &&
          output?.role === "tool" &&
          output.toolCallId === call.id &&
          output.name === call.name &&
          request?.role === "assistant" &&
          canonicalArguments(request.toolCalls ?? []) === canonicalArguments([call]) &&
          canonicalArguments(history.slice(0, boundary)) === canonicalArguments(replay.messages)
        ) {
          // The checkpoint contains the question and its answer. Complete the old
          // decision under its ledger guard before asking the model for the next turn.
          await input.decisionStore.complete(replay);
          replay = null;
        }
      }
      if (replay) {
        activeDecision = replay;
        history.splice(0, history.length, ...structuredClone(replay.messages));
      }
      const initialHistory = structuredClone(history);
      const progress = input.mode ? new SdkToolProgress(history) : undefined;
      let batchCalls = activeDecision?.result.toolCalls ?? [];
      const batchOutputs = new Map<string, string>();
      let partialResearch = false;
      // The SDK resolves names again while processing a batch. Keep setup tools
      // recognizable for ledger replay even after the first call changed targets.
      const setupTool = (name: string) =>
        input.mode === "agent" && (name === "start_project" || name === "workspace_create");
      const enabled = (name: string) => input.isToolEnabled?.(name) ?? true;
      const model = new KatakuModel({
        provider: {
          chat: async (...args) => {
            if (replay) {
              const decision = replay;
              replay = null;
              return {
                ...structuredClone(decision.result),
                decisionId: decision.id,
                replayed: true,
              };
            }
            // Registration for recovery must not advertise unavailable tools.
            args[1] = args[1].filter((tool) => enabled(tool.name));
            if (!input.mode && !input.continueAfterRoundLimit && rounds >= input.maxRounds) {
              const [messages, , apiKey, modelId, baseUrl, options] = args;
              const final = await input.provider.chat(
                [
                  ...messages,
                  {
                    role: "system",
                    content:
                      "Give the user your final answer using the available results. No more tool calls are available for this turn.",
                  },
                ],
                [],
                apiKey,
                modelId,
                baseUrl,
                options,
              );
              if (final.toolCalls.length)
                throw new Error("Conversation tool limit reached before final answer");
              return final;
            }
            if (input.mode === "plan" && progress?.researchStalled(input.stallRecoveryLimit ?? 3)) {
              const [messages, , apiKey, modelId, baseUrl, options] = args;
              const result = await input.provider.chat(
                [
                  ...messages,
                  {
                    role: "system",
                    content:
                      "Hentikan riset. Berikan hasil sementara berdasarkan sumber yang diperoleh, dan jelaskan yang belum dapat diverifikasi.",
                  },
                ],
                [],
                apiKey,
                modelId,
                baseUrl,
                { ...options, onText: undefined },
              );
              if (result.toolCalls.length || !result.content.trim())
                throw new Error("Riset terhenti tanpa rangkuman yang dapat disimpan.");
              partialResearch = true;
              return { ...result, content: "**Hasil sementara**\n\n" + result.content };
            }
            if (progress?.repeated(input.stallRepeatLimit ?? 3)) {
              const [messages, tools, apiKey, modelId, baseUrl, options] = args;
              return input.provider.chat(
                [
                  ...messages,
                  {
                    role: "system",
                    content:
                      "Tool dan hasil yang sama berulang. Gunakan hasil yang tersedia atau pilih pendekatan lain.",
                  },
                ],
                tools,
                apiKey,
                modelId,
                baseUrl,
                options,
              );
            }
            return input.provider.chat(...args);
          },
        },
        apiKey: input.apiKey,
        model: input.model,
        baseUrl: input.baseUrl,
        reasoningEffort: input.reasoningEffort,
        contextWindow: input.contextWindow,
        summaryProvider: input.provider,
        canSummarize: () => !replay,
        beforeRequest: input.onModelWait,
        prepareResult: (result) => {
          if (result.replayed) return result;
          const question =
            input.clarificationToolName &&
            result.toolCalls.find((call) => call.name === input.clarificationToolName);
          if (question) return { ...result, toolCalls: [question] };
          const approval = result.toolCalls.find((call) =>
            input.approvalBridge?.requiresApproval(call),
          );
          if (approval) return { ...result, toolCalls: [approval] };
          // Choose a single target before asking for work in the updated scope.
          const setup = result.toolCalls.find((call) => setupTool(call.name) && enabled(call.name));
          return setup ? { ...result, toolCalls: [setup] } : result;
        },
        onResult: async (result, durationMs) => {
          if (
            !result.replayed &&
            progress?.repeated(input.stallRepeatLimit ?? 3) &&
            progress.sameBatch(result.toolCalls)
          )
            throw new Error("Agent dihentikan karena mengulang tool yang sama tanpa progres.");
          if (input.decisionStore) {
            if (!result.replayed) activeDecision = await input.decisionStore.save(result, history);
            if (!activeDecision)
              throw new RunRecoveryPause(
                "operation_mismatch",
                "A replayed response has no owning model decision.",
              );
            result.decisionId = activeDecision.id;
          }
          if (result.toolCalls.length) {
            batchCalls = result.toolCalls;
            batchOutputs.clear();
            const alreadyCheckpointed =
              result.replayed &&
              result.toolCalls.every((call) =>
                input.checkpoint?.messages.some((message) =>
                  message.toolCalls?.some((saved) => saved.id === call.id),
                ),
              );
            if (!alreadyCheckpointed) rounds++;
            pending = result.toolCalls.length;
            history.push({
              role: "assistant",
              content: result.content,
              toolCalls: structuredClone(result.toolCalls),
            });
          }
          await events.modelResult(result, durationMs);
        },
      });
      const executeTool = async (call: ToolCall, rejection?: string) => {
        if (!input.decisionStore) return rejection ?? input.runTool(call);
        if (!activeDecision)
          throw new RunRecoveryPause(
            "operation_mismatch",
            "Tool dispatch requires a saved model decision.",
          );
        const position = activeDecision.result.toolCalls.findIndex(
          (item) => item.id === call.id,
        );
        if (position < 0)
          throw new RunRecoveryPause(
            "operation_mismatch",
            "Tool call is not part of the saved decision.",
          );
        try {
          const result = await input.decisionStore.execute(
            activeDecision,
            position,
            call,
            async () => {
              // Cached results are read above this boundary. A stale call
              // without a receipt must never create a second target.
              if (!enabled(call.name))
                return JSON.stringify({
                  ok: false,
                  error: { code: "tool_unavailable", message: "Gunakan target yang sudah terhubung." },
                });
              return rejection ?? input.runTool(call);
            },
            input.captureToolState,
          );
          if (result.replayed && result.recoveryState)
            await input.restoreToolState?.(result.recoveryState);
          return result.output;
        } catch (error) {
          if (recoveryPauseFrom(error)) throw error;
          throw new RunRecoveryPause(
            "operation_uncertain",
            "Tool result or recovery context could not be committed; reconcile the saved operation before continuing.",
          );
        }
      };
      const agent = new Agent({
        name: "Kataku",
        model,
        tools: createSdkTools(
          {
            ...input,
            isToolEnabled: (name) => enabled(name) || (!!input.decisionStore && setupTool(name)),
            runTool: executeTool,
          },
          {
            rejectPatch: executeTool,
            rejectBrowser: executeTool,
            needsApproval: input.approvalBridge
              ? async (call) => {
                  if (!input.approvalBridge!.requiresApproval(call)) return false;
                  if (!activeDecision || !input.decisionStore)
                    throw new RunRecoveryPause(
                      "operation_uncertain",
                      "Native approval preparation requires a durable model decision.",
                    );
                  const position = activeDecision.result.toolCalls.findIndex(
                    (item) => item.id === call.id,
                  );
                  if (position < 0)
                    throw new RunRecoveryPause(
                      "operation_mismatch",
                      "Approval call is not part of its saved model decision.",
                    );
                  const result = await input.decisionStore.execute(
                    activeDecision,
                    position,
                    call,
                    () => input.approvalBridge!.prepare(call),
                    input.captureToolState,
                    "approval-preview",
                  );
                  if (result.replayed && result.recoveryState)
                    await input.restoreToolState?.(result.recoveryState);
                  const output = JSON.parse(result.output);
                  if (output?.error?.code !== "approval_required") return false;
                  // A non-interrupting result goes through the normal tool hooks.
                  // Only an actual interruption needs a separate review event.
                  events.toolStarted(call);
                  events.toolFinished(call, result.output);
                  return true;
                }
              : undefined,
            before: async (call) => {
              events.toolStarted(call);
            },
            after: async (call, output, failure) => {
              const state = events.toolFinished(call, output, failure);
              history.push({ role: "tool", name: call.name, toolCallId: call.id, content: output });
              if (progress) batchOutputs.set(call.id, output);
              if (state.clarification)
                pause = { status: "waiting_input", content: state.clarification, call };
              else if (state.status === "approval_required" && input.pauseForApproval)
                pause = {
                  status: "waiting",
                  content: "Periksa operasi di atas untuk melanjutkan.",
                };
              pending--;
              if (pending === 0) {
                if (
                  progress &&
                  batchCalls.length &&
                  batchCalls.every((item) => batchOutputs.has(item.id))
                )
                  progress.record(batchCalls, batchOutputs);
                await input.onRoundComplete?.(history, rounds, sdkCheckpointMetadata());
                if (activeDecision && input.decisionStore)
                  await input.decisionStore.complete(activeDecision);
                activeDecision = null;
              }
            },
          },
        ),
        toolUseBehavior: async () =>
          pause
            ? { isFinalOutput: true, isInterrupted: undefined, finalOutput: pause.content }
            : { isFinalOutput: false, isInterrupted: undefined },
      });
      let restored: Awaited<ReturnType<typeof restoreSdkCheckpoint>> | undefined;
      if (
        input.checkpoint?.resumeStrategy === "run-state" ||
        input.checkpoint?.serializedRunState
      ) {
        if (!input.executionContext)
          throw new RunRecoveryPause(
            "operation_mismatch",
            "Snapshot recovery requires the authorized run context.",
          );
        restored = await restoreSdkCheckpoint(agent, input.checkpoint, input.executionContext, {
          hasPendingOperations: Boolean(activeDecision),
        });
        if (restored.strategy === "run-state") {
          // Native state already contains the accepted model response. Retain its
          // ledger decision for pending tools, without replaying it as a new response.
          replay = null;
          history.splice(0, history.length, ...structuredClone(input.checkpoint.messages));
          const interruptions = restored.state.getInterruptions();
          pending =
            activeDecision?.result.toolCalls.filter(
              (call) =>
                !history.some(
                  (message) => message.role === "tool" && message.toolCallId === call.id,
                ),
            ).length ?? 0;
          let unresolved = false;
          for (const interruption of interruptions) {
            if (!input.approvalBridge || !activeDecision) {
              unresolved = true;
              continue;
            }
            const raw = interruption.rawItem;
            if (raw.type !== "function_call")
              throw new RunRecoveryPause("operation_mismatch", "Unsupported native approval item.");
            const call: ToolCall = {
              id: raw.callId,
              name: raw.name,
              arguments: parseCallArguments(raw.arguments),
            };
            if ((await input.approvalBridge.resolve(call, activeDecision)) === "applied") {
              // Kataku already performed the effect. The SDK tool invocation is
              // allowed solely to consume its completed ledger output.
              restored.state.approve(interruption);
            } else unresolved = true;
          }
          if (unresolved) {
            return {
              ...base(),
              status: "waiting",
              content: "Operasi yang tersimpan masih memerlukan keputusan persetujuan.",
            };
          }
        }
      }
      if (
        input.sessionStore &&
        restored?.strategy === "run-state" &&
        !input.checkpoint?.sdkSessionItems
      ) {
        throw new RunRecoveryPause(
          "operation_uncertain",
          "Native Session append boundary is missing; recovery requires review.",
        );
      }
      const session = new KatakuSession(
        input.executionContext?.runId ?? "ephemeral",
        input.sessionStore
          ? sessionStoreForAttempt(
              input.sessionStore,
              restored?.strategy === "run-state"
                ? input.checkpoint!.sdkSessionItems!
                : toSdkMessages(initialHistory),
            )
          : inMemoryHistoryStore(
              restored?.strategy === "run-state" && input.checkpoint?.sdkSessionItems
                ? input.checkpoint.sdkSessionItems
                : toSdkMessages(initialHistory),
            ),
      );
      const stream = await createSdkRunner().run(
        agent,
        restored?.strategy === "run-state" ? restored.state : [],
        {
          stream: true,
          signal: input.signal,
          session,
          context: input.executionContext
            ? checkpointExecutionContext(input.executionContext)
            : undefined,
          maxTurns:
            input.mode === "plan" || input.mode === "agent" || input.continueAfterRoundLimit
              ? null
              : input.maxRounds + 1,
        },
      );
      for await (const event of stream) {
        if (event.type !== "raw_model_stream_event") continue;
        const data = event.data;
        if (data.type === "output_text_delta") await input.onModelText?.(data.delta);
        else if (data.type === "model" && data.event?.type === "kataku.reasoning_delta") {
          await input.onModelReasoning?.(clipText(data.event.delta, 12_000));
        }
      }
      await stream.completed;
      input.signal?.throwIfAborted();
      if (stream.interruptions.length) {
        if (!input.executionContext || !input.onRoundComplete)
          throw new RunRecoveryPause(
            "operation_uncertain",
            "SDK interruption has no durable checkpoint owner.",
          );
        const snapshot = serializeSdkRunState(stream.state, input.executionContext);
        await input.onRoundComplete(history, rounds, {
          ...sdkCheckpointMetadata(snapshot),
          sdkSessionItems: await session.getItems(),
        });
        // Approval resolution remains server-side. Do not complete its saved
        // decision or dispatch pending tools simply because state was restored.
        return {
          ...base(),
          status: "waiting",
          content: "Periksa operasi yang menunggu persetujuan untuk melanjutkan.",
        };
      }
      if (pause) {
        if (pause.status === "waiting_input") {
          const options = Array.isArray(pause.call?.arguments.options)
            ? pause.call.arguments.options
            : [];
          const labels = new Set<string>();
          let recommended = false;
          const choices = options.slice(0, 4).flatMap((option) => {
            if (!option || typeof option !== "object" || typeof option.label !== "string")
              return [];
            const label = option.label.trim().slice(0, 120);
            if (!label || labels.has(label)) return [];
            labels.add(label);
            const preferred = !recommended && option.recommended === true;
            recommended ||= preferred;
            return [
              {
                label,
                description:
                  typeof option.description === "string"
                    ? option.description.trim().slice(0, 300)
                    : undefined,
                recommended: preferred,
              },
            ];
          });
          events.emit({
            type: "waiting_input",
            clarification: { question: pause.content, options: choices },
          });
        }
        return {
          ...base(),
          status: pause.status,
          content: pause.content,
          ...(pause.status === "waiting_input" ? { clarification: true } : {}),
        };
      }
      if (typeof stream.finalOutput !== "string" || !stream.finalOutput.trim() || pending)
        throw new Error("Agent has no valid final answer or has pending tools");
      history.push({ role: "assistant", content: stream.finalOutput });
      await input.onRoundComplete?.(history, rounds, {
        ...sdkCheckpointMetadata(),
        finalAnswer: stream.finalOutput,
      });
      if (activeDecision && input.decisionStore) {
        await input.decisionStore.complete(activeDecision);
        activeDecision = null;
      }
      events.emit({ type: "completed" });
      return {
        ...base(),
        status: "completed",
        content: stream.finalOutput,
        ...(partialResearch ? { stopReason: "research_stalled" } : {}),
      };
    } catch (error) {
      if (input.signal?.aborted) {
        events.emit({ type: "cancelled" });
        return { ...base(), status: "cancelled", content: "Dihentikan." };
      }
      const recovery = recoveryPauseFrom(error);
      if (recovery) {
        return {
          ...base(),
          status: "paused",
          content: clipText(recovery.message, 2000),
          error: clipText(recovery.message, 2000),
          stopReason: recovery.code,
        };
      }
      const message = clipText(error instanceof Error ? error.message : String(error), 2000);
      events.emit({ type: "failed", error: message, stack: errorStack(error) });
      return {
        ...base(),
        status: "failed",
        content: "Agent gagal dijalankan.",
        error: message,
        stopReason: "runtime_error",
      };
    }
  }
}
