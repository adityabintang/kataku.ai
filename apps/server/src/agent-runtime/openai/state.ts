import { RunContext, RunState, type Agent } from "@openai/agents";
import type { LLMMessage } from "../../llm";
import {
  parseRuntimeName,
  type AgentExecutionContext,
  type RuntimeCheckpointMetadata,
} from "../runtime";
import type { AgentCheckpointState } from "../types";
import { AGENTS_SDK_VERSION } from "./runner";
import { RunRecoveryPause } from "../decisions";

export class UnsafeCheckpointResumeError extends RunRecoveryPause {
  constructor(reason: string) {
    super("operation_uncertain", `Run paused: ${reason}`);
  }
}

export function checkpointExecutionContext(context: AgentExecutionContext): AgentExecutionContext {
  return {
    organizationId: context.organizationId,
    userId: context.userId,
    agentId: context.agentId,
    conversationId: context.conversationId,
    ...(context.runId ? { runId: context.runId } : {}),
  };
}

/** Only server-produced state is accepted; provider instances and credentials
 * never enter the persisted application context, including when callers add fields. */
export function serializeSdkRunState(
  state: Pick<RunState<any, any>, "toString">,
  context: AgentExecutionContext,
): string {
  try {
    const snapshot = JSON.parse(state.toString({ includeTracingApiKey: false }));
    if (!snapshot.context || typeof snapshot.context !== "object")
      throw new Error("Missing context");
    if (Object.keys(snapshot.pendingAgentToolRuns ?? {}).length) {
      throw new Error("Nested resumptions require a separate serialization policy");
    }
    snapshot.context.context = checkpointExecutionContext(context);
    delete snapshot.context.toolInput;
    // Traces are rebuilt in the current process, never transferred with state.
    snapshot.trace = null;
    snapshot.currentAgentSpan = undefined;
    return JSON.stringify(snapshot);
  } catch {
    throw new UnsafeCheckpointResumeError(
      "SDK state could not be serialized with the supported single-agent context policy",
    );
  }
}

export function checkpointRuntime(state: Partial<RuntimeCheckpointMetadata> | null | undefined) {
  // Missing runtime identifies historical legacy checkpoints, independent of current defaults.
  return parseRuntimeName(state?.runtime ?? "legacy");
}

export function sdkCheckpointMetadata(serializedRunState?: string): RuntimeCheckpointMetadata {
  return {
    schemaVersion: 2,
    runtime: "openai-agents",
    sdkVersion: AGENTS_SDK_VERSION,
    resumeStrategy: serializedRunState ? "run-state" : "history",
    ...(serializedRunState ? { serializedRunState } : {}),
  };
}

export function hasAmbiguousPendingOperations(messages: readonly LLMMessage[]): boolean {
  const pending = new Set<string>();
  for (const message of messages) {
    for (const call of message.toolCalls ?? []) pending.add(call.id);
    if (message.role !== "tool" || !message.toolCallId) continue;
    try {
      const result = JSON.parse(message.content);
      if (
        result?.error?.code === "approval_required" ||
        result?.error?.code === "operation_uncertain" ||
        result?.error?.code === "clarification_required" ||
        ["backend_error", "timeout", "cancelled", "network_timeout"].includes(result?.error?.code)
      )
        continue;
    } catch {
      /* plain text completed result */
    }
    pending.delete(message.toolCallId);
  }
  return pending.size > 0;
}

/** The caller rebuilds the Agent, tools, context and permissions before restoring. */
export async function restoreSdkCheckpoint<TAgent extends Agent<any, any>>(
  agent: TAgent,
  checkpoint: AgentCheckpointState,
  context: AgentExecutionContext,
  options: { hasPendingOperations?: boolean } = {},
) {
  if (checkpointRuntime(checkpoint) !== "openai-agents")
    throw new UnsafeCheckpointResumeError("checkpoint belongs to the legacy runtime");
  if (checkpoint.schemaVersion !== 2)
    throw new UnsafeCheckpointResumeError("unsupported Kataku checkpoint schema");
  if (checkpoint.serializedRunState) {
    let savedContext: Partial<AgentExecutionContext> | undefined;
    try {
      savedContext = JSON.parse(checkpoint.serializedRunState).context?.context;
    } catch {
      /* Compatibility fallback below. */
    }
    if (
      savedContext &&
      ["organizationId", "userId", "agentId", "conversationId", "runId"].some((field) => {
        const key = field as keyof AgentExecutionContext;
        return savedContext?.[key] !== undefined && savedContext[key] !== context[key];
      })
    )
      throw new UnsafeCheckpointResumeError(
        "SDK snapshot context does not match the authorized run",
      );
  }
  if (
    checkpoint.resumeStrategy === "run-state" &&
    checkpoint.serializedRunState &&
    checkpoint.sdkVersion === AGENTS_SDK_VERSION
  ) {
    try {
      return {
        strategy: "run-state" as const,
        state: await RunState.fromStringWithContext(
          agent,
          checkpoint.serializedRunState,
          new RunContext(context),
          { contextStrategy: "replace" },
        ),
      };
    } catch {
      /* Only completed, unambiguous history is eligible for fallback. */
    }
  }
  if (options.hasPendingOperations || hasAmbiguousPendingOperations(checkpoint.messages)) {
    throw new UnsafeCheckpointResumeError(
      "SDK snapshot is unavailable or incompatible and pending effects require reconciliation",
    );
  }
  return { strategy: "history" as const, messages: structuredClone(checkpoint.messages) };
}
