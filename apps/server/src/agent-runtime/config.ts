import { configuredRuntimeName } from "./runtime";

function numberEnv(name: string, fallback: number): number {
  const value = process.env[name];
  if (!value) return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function booleanEnv(name: string, fallback: boolean): boolean {
  const value = process.env[name]?.trim().toLowerCase();
  if (!value) return fallback;
  if (["1", "true", "yes", "on"].includes(value)) return true;
  if (["0", "false", "no", "off"].includes(value)) return false;
  return fallback;
}

const leaseMs = Math.max(5_000, Math.floor(numberEnv("AGENT_LEASE_MS", 60_000)));
const heartbeatMs = Math.min(
  Math.floor(leaseMs / 3),
  Math.max(100, Math.floor(numberEnv("AGENT_HEARTBEAT_MS", 10_000))),
);

const pilotOrganizationIds = new Set(
  (process.env.AGENT_SDK_PILOT_ORG_IDS ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean),
);

export const agentRuntimeConfig = {
  runtime: configuredRuntimeName(process.env.AGENT_RUNTIME),
  pilotOrganizationIds,
  sdkTracingEnabled: booleanEnv("AGENT_SDK_TRACING_ENABLED", false),
  sdkToolConcurrency: numberEnv("AGENT_SDK_TOOL_CONCURRENCY", 1),
  enabled: booleanEnv("AGENT_PERSISTENT_ENABLED", false),
  workerConcurrency: Math.max(1, Math.floor(numberEnv("AGENT_WORKER_CONCURRENCY", 3))),
  workerPollMs: Math.max(100, Math.floor(numberEnv("AGENT_WORKER_POLL_MS", 1_000))),
  heartbeatMs,
  leaseMs,
  progressIntervalRounds: numberEnv("AGENT_PROGRESS_INTERVAL_ROUNDS", 25),
  contextCompactionEnabled: booleanEnv("AGENT_CONTEXT_COMPACTION_ENABLED", true),
  contextCompactionThreshold: numberEnv("AGENT_CONTEXT_COMPACTION_THRESHOLD", 0.8),
  contextCompactionTarget: numberEnv("AGENT_CONTEXT_COMPACTION_TARGET", 0.4),
  fastRetryLimit: Math.floor(numberEnv("AGENT_FAST_RETRY_LIMIT", 5)),
  retryBaseMs: numberEnv("AGENT_RETRY_BASE_MS", 2_000),
  retryMaxMs: numberEnv("AGENT_RETRY_MAX_MS", 900_000),
  stallDetectionEnabled: booleanEnv("AGENT_STALL_DETECTION_ENABLED", true),
  stallRepeatLimit: numberEnv("AGENT_STALL_REPEAT_LIMIT", 3),
  stallRecoveryLimit: numberEnv("AGENT_STALL_RECOVERY_LIMIT", 3),
};

/** Resolve the runtime only for a new run. Existing runs always use their stored runtime. */
export function runtimeForOrganization(organizationId: string) {
  if (pilotOrganizationIds.has(organizationId)) return "openai-agents" as const;
  return agentRuntimeConfig.runtime;
}

export type AgentRuntimeConfig = typeof agentRuntimeConfig;
