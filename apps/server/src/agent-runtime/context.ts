export interface ContextBudgetInput {
  contextCapacity: number;
  outputReserve: number;
  safetyMargin: number;
  inputTokens: number;
  compactionThreshold?: number;
  compactionTarget?: number;
}

export interface ContextBudget {
  inputBudget: number;
  usage: number;
  action: "continue" | "trim" | "compact" | "overflow";
  targetTokens: number;
}

export function calculateContextBudget(input: ContextBudgetInput): ContextBudget {
  const inputBudget = Math.max(1, input.contextCapacity - input.outputReserve - input.safetyMargin);
  const usage = input.inputTokens / inputBudget;
  const threshold = input.compactionThreshold ?? 0.8;
  const target = input.compactionTarget ?? 0.4;
  const action =
    input.inputTokens > inputBudget
      ? "overflow"
      : usage >= threshold
        ? "compact"
        : usage >= 0.7
          ? "trim"
          : "continue";
  return {
    inputBudget,
    usage,
    action,
    targetTokens: Math.max(1, Math.floor(inputBudget * target)),
  };
}

export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(Buffer.byteLength(text, "utf8") / 3.5);
}
