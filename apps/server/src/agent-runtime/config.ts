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

export const agentRuntimeConfig = {
  enabled: booleanEnv("AGENT_PERSISTENT_ENABLED", false),
  workerConcurrency: numberEnv("AGENT_WORKER_CONCURRENCY", 3),
  workerPollMs: numberEnv("AGENT_WORKER_POLL_MS", 1_000),
  heartbeatMs: numberEnv("AGENT_HEARTBEAT_MS", 10_000),
  leaseMs: numberEnv("AGENT_LEASE_MS", 60_000),
  progressIntervalRounds: numberEnv("AGENT_PROGRESS_INTERVAL_ROUNDS", 25),
  contextCompactionEnabled: booleanEnv("AGENT_CONTEXT_COMPACTION_ENABLED", true),
  contextCompactionThreshold: numberEnv("AGENT_CONTEXT_COMPACTION_THRESHOLD", 0.8),
  contextCompactionTarget: numberEnv("AGENT_CONTEXT_COMPACTION_TARGET", 0.4),
  fastRetryLimit: numberEnv("AGENT_FAST_RETRY_LIMIT", 5),
  retryBaseMs: numberEnv("AGENT_RETRY_BASE_MS", 2_000),
  retryMaxMs: numberEnv("AGENT_RETRY_MAX_MS", 900_000),
  stallDetectionEnabled: booleanEnv("AGENT_STALL_DETECTION_ENABLED", true),
  stallRepeatLimit: numberEnv("AGENT_STALL_REPEAT_LIMIT", 3),
  stallRecoveryLimit: numberEnv("AGENT_STALL_RECOVERY_LIMIT", 3),
};

export type AgentRuntimeConfig = typeof agentRuntimeConfig;
