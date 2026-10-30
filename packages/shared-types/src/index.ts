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
