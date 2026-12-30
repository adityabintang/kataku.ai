import type { CodingAgentLoopInput, CodingAgentLoopResult } from "../coding/agent-run";
import type { LLMMessage, ToolCall } from "../llm";
import type { SessionHistoryStore } from "./openai/session";
import type { RunDecision, RunDecisionStore, ToolRecoveryState } from "./decisions";
import type { AgentCheckpointState } from "./types";
import type { AgentInputItem } from "@openai/agents";

export type AgentRuntimeName = "legacy" | "openai-agents";

export interface RuntimeCheckpointMetadata {
  schemaVersion: 2;
  runtime: AgentRuntimeName;
  sdkVersion?: string;
  serializedRunState?: string;
  resumeStrategy: "history" | "run-state";
  /** Exact SDK Session append boundary at native interruption. */
  sdkSessionItems?: AgentInputItem[];
  finalAnswer?: string;
}

export function parseRuntimeName(value: string | undefined): AgentRuntimeName {
  const name = value?.trim() || "legacy";
  if (name !== "legacy" && name !== "openai-agents") {
    throw new Error(`Unknown AGENT_RUNTIME: ${name}`);
  }
  return name;
}

/** New-run selection defaults to SDK; historical missing metadata stays legacy. */
export function configuredRuntimeName(value: string | undefined): AgentRuntimeName {
  return parseRuntimeName(value?.trim() || "openai-agents");
}

/** Context is rebuilt by Kataku; it must never be serialized as SDK state. */
export interface AgentExecutionContext {
  organizationId: string;
  userId: string;
  agentId: string;
  conversationId: string;
  runId?: string;
}

/** The existing tool runner remains responsible for validation and authorization. */
export interface AgentRuntimeInput extends Omit<CodingAgentLoopInput, "onRoundComplete"> {
  isToolEnabled?: (name: string) => boolean;
  executionContext?: AgentExecutionContext;
  checkpoint?: AgentCheckpointState;
  approvalBridge?: {
    requiresApproval: (call: ToolCall) => boolean;
    /** Prepare a proposal only; never apply its external effect here. */
    prepare: (call: ToolCall) => Promise<string>;
    /** Accept only a result already applied and published by Kataku's service. */
    resolve: (call: ToolCall, decision: RunDecision) => Promise<"pending" | "applied">;
  };
  sessionStore?: SessionHistoryStore;
  decisionStore?: RunDecisionStore;
  captureToolState?: () => ToolRecoveryState;
  initialToolState?: ToolRecoveryState;
  restoreToolState?: (state: ToolRecoveryState) => Promise<void>;
  onRoundComplete?: (
    messages: LLMMessage[],
    rounds: number,
    metadata?: RuntimeCheckpointMetadata,
  ) => Promise<void>;
}

export interface AgentRuntimeResume {
  messages: LLMMessage[];
}

export interface AgentRuntime {
  readonly name: AgentRuntimeName;
  run(input: AgentRuntimeInput): Promise<CodingAgentLoopResult>;
  resume(input: AgentRuntimeInput, state: AgentRuntimeResume): Promise<CodingAgentLoopResult>;
}
