export type OrgRole = "owner" | "member";
export type ChannelRole = "owner" | "member";
export type ChannelType = "telegram";
export type MessageSource = "dashboard" | "telegram";
export type MessageRole = "system" | "user" | "assistant" | "tool";

export interface User {
  id: string;
  email: string;
  name: string | null;
  emailVerifiedAt: string | null;
  createdAt: string;
}
export interface Organization {
  id: string;
  name: string;
  createdAt: string;
  role: OrgRole;
}
export interface Invitation {
  id: string;
  organizationId: string;
  email: string;
  role: OrgRole;
  status: "pending" | "accepted" | "revoked" | "expired";
  expiresAt: string;
  createdAt: string;
}
export interface Agent {
  id: string;
  organizationId: string;
  ownerUserId: string;
  name: string;
  avatar: string | null;
  systemPrompt: string;
  modelConfig: {
    provider: string;
    providerName?: string;
    model: string;
    baseUrl?: string;
    codingTools?: boolean;
  };
  createdAt: string;
}
export interface Channel {
  id: string;
  organizationId: string;
  agentId: string;
  type: ChannelType;
  isHome: boolean;
  status: string;
  createdAt: string;
}
export interface ChannelUser {
  id: string;
  channelId: string;
  userId: string;
  externalUserId: string;
  role: ChannelRole;
  status: "pending" | "allowed" | "revoked";
  method: "pairing" | "allowlist";
}
export interface Conversation {
  id: string;
  organizationId: string;
  agentId: string;
  userId: string;
  title: string | null;
  status: "active" | "archived";
  createdAt: string;
  updatedAt: string;
}
export interface Message {
  id: string;
  conversationId: string;
  role: MessageRole;
  content: string;
  source: MessageSource;
  toolName?: string | null;
  createdAt: string;
}
export interface MemoryEntry {
  id: string;
  organizationId: string;
  agentId: string;
  userId: string;
  content: string;
  createdAt: string;
}
export interface Skill {
  id: string;
  name: string;
  instructions: string;
  createdAt: string;
}
export interface ScheduledTask {
  id: string;
  organizationId: string;
  agentId: string;
  userId: string;
  schedule: string;
  prompt: string;
  deliverTo: string | null;
  enabled: boolean;
  lastRunAt: string | null;
  nextRunAt: string | null;
  createdAt: string;
}
export interface ChatRequest {
  agentId: string;
  conversationId?: string;
  content: string;
}
export interface ChatResponse {
  conversation: Conversation;
  message: Message;
  toolEvents: { name: string; status: string }[];
}

/* Activity recorded for a chat run. Persisted in coding_runs.events and streamed live. */
export type StepStatus = "running" | "done" | "failed" | "approval_required" | "rejected" | "expired";
export type SourceLink = { url: string; title: string };
export { browserProgress } from "./browser-progress";
export type BrowserActivity = {
  engine:'http'|'blood'|'chromium';action:string;url?:string;title?:string;durationMs:number;
  fallbackReason?:string;screenshotId?:string;width?:number;height?:number;
};
export type PlanStatus = "pending" | "in_progress" | "completed";
export type Plan = { title: string; steps: { title: string; status: PlanStatus }[] };
export type Todo = { content: string; status: PlanStatus };
export type CommitFile = {
  path: string;
  status: "added" | "modified" | "deleted" | "renamed";
  added?: number;
  removed?: number;
};
export type CommitInfo = {
  hash: string;
  shortHash: string;
  message: string;
  author: string;
  date: string;
  files: CommitFile[];
};
/** Tokens of the latest model request, which is what currently occupies the context window. */
export type ContextUsage = {
  model: string;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens?: number;
  /** True when the provider reported no usage and the server estimated from text length. */
  estimated: boolean;
  /** Absent when the model's window is not known. */
  contextWindow?: number;
};
export type SubagentStep = {
  toolCallId: string;
  toolName: string;
  detail?: string;
  status: StepStatus;
  output?: string;
  error?: string;
  durationMs?: number;
};
export type Subagent = {
  id: string;
  name: string;
  model: string;
  task: string;
  status: "running" | "done" | "failed";
  steps: SubagentStep[];
  result?: string;
  error?: string;
  durationMs?: number;
  sources?: SourceLink[];
};
export type ClarificationOption = { label: string; description?: string; recommended?: boolean };
export type Clarification = {
  question: string;
  options: ClarificationOption[];
  allowCustom?: boolean;
  status?: "pending" | "answered" | "skipped";
};

export type RunEvent = {
  clarification?: Clarification;
  type:
    | "started"
    | "tool_started"
    | "tool_finished"
    | "completed"
    | "cancelled"
    | "failed"
    | "waiting_input"
    | "reasoning"
    | "usage"
    | "plan"
    | "queue"
    | "clarification"
    | "subagent"
    | "browser_activity";
  at: string;
  toolName?: string;
  browserActivity?: BrowserActivity;
  toolCallId?: string;
  status?: string;
  detail?: string;
  /** Tool arguments with secrets and file contents removed. */
  args?: Record<string, unknown>;
  output?: string;
  exitCode?: number;
  durationMs?: number;
  error?: string;
  stack?: string;
  sources?: SourceLink[];
  commit?: CommitInfo;
  /** The to-do item that was in progress when the step started. */
  task?: string;
  /** Reasoning text sent by the provider. */
  text?: string;
  usage?: ContextUsage;
  plan?: Plan;
  todos?: Todo[];
  subagent?: Subagent;
};
