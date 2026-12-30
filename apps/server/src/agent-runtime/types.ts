import type { LLMMessage, ReasoningEffort } from "../llm";
import type { ChatMode } from "../artifacts";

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

export interface AgentCheckpointState {
  objective: string;
  messages: LLMMessage[];
  summary?: AgentContextSummary;
  mode?: ChatMode;
  model: { provider: string; id: string; baseUrl?: string };
  reasoningEffort?: ReasoningEffort;
  round: number;
  partialContent?: string;
  activeToolCallId?: string;
  workspaceId?: string;
  projectRevision?: string;
  referenceRevisionIds?: string[];
}

export interface LeasedRun {
  id: string;
  organizationId: string;
  userId: string;
  agentId: string;
  conversationId: string;
  leaseOwner: string;
  leaseVersion: number;
  checkpointVersion: number;
  stopRequestedAt: string | null;
}

export interface TokenUsage {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  source?: "provider" | "estimated";
}
