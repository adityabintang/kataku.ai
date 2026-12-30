import { Runner } from "@openai/agents";
import { agentRuntimeConfig } from "../config";

export const AGENTS_SDK_VERSION = "0.25.0";

/** A fresh Runner per run avoids shared configuration and credential state. */
export function createSdkRunner() {
  const concurrency = agentRuntimeConfig.sdkToolConcurrency;
  if (!Number.isInteger(concurrency) || concurrency !== 1) {
    throw new Error("AGENT_SDK_TOOL_CONCURRENCY must be 1 during the migration");
  }
  return new Runner({
    tracingDisabled: !agentRuntimeConfig.sdkTracingEnabled,
    traceIncludeSensitiveData: false,
    modelSettings: { retry: { maxRetries: 0 } },
    toolExecution: { maxFunctionToolConcurrency: concurrency },
  });
}
