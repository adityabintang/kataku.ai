import type { LLMMessage, ReasoningEffort } from "../llm";
import type { ChatMode } from "../artifacts";
import type { AgentRuntimeName, RuntimeCheckpointMetadata } from "./runtime";
import type { AgentInputItem } from "@openai/agents";

export type PersistentRunStatus =
  | "queued"
  | "running"
  | "retrying"
  | "waiting"
  | "waiting_input"
  | "paused"
  | "completed"
  | "failed"
  | "cancelled";

export interface AgentContextSummary {
  objective: string;
  instructions: string[];
  decisions: string[];
  completedTasks: string[];
  pendingTasks: string[];
  importantFiles: string[];
  unresolvedErrors: string[];
  testResults: string[];
  nextActions: string[];
}

export interface AgentCheckpointState extends Partial<RuntimeCheckpointMetadata> {
  promptVersion?: string;
  objective: string;
  messages: LLMMessage[];
  summary?: AgentContextSummary;
  mode?: ChatMode;
  telegramOrigin?: { channelId: string; pairingId: string; chatId?: string };
  model: { provider: string; id: string; baseUrl?: string };
  reasoningEffort?: ReasoningEffort;
  round: number;
  partialContent?: string;
  activeToolCallId?: string;
  workspaceId?: string;
  projectRevision?: string;
  referenceRevisionIds?: string[];
  documentBases?: string[];
  outputRevisionIds?: string[];
  sdkSessionItems?: AgentInputItem[];
}

export interface LeasedRun {
  id: string;
  runtime: AgentRuntimeName;
  organizationId: string;
  userId: string;
  agentId: string;
  conversationId: string;
  leaseOwner: string;
  leaseVersion: number;
  checkpointVersion: number;
  providerRetryCount?: number;
  stopRequestedAt: string | null;
}

export interface TokenUsage {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  source?: "provider" | "estimated";
}
