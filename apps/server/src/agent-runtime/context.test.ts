import { describe, expect, test } from "bun:test";
import { calculateContextBudget, estimateTokens } from "./context";

describe("context budget", () => {
  test("uses capacity after output reserve and safety margin", () => {
    const budget = calculateContextBudget({
      contextCapacity: 128_000,
      outputReserve: 12_000,
      safetyMargin: 4_000,
      inputTokens: 89_600,
    });
    expect(budget.inputBudget).toBe(112_000);
    expect(budget.usage).toBe(0.8);
    expect(budget.action).toBe("compact");
    expect(budget.targetTokens).toBe(44_800);
  });

  test("does not use cumulative run tokens", () => {
    const budget = calculateContextBudget({
      contextCapacity: 128_000,
      outputReserve: 12_000,
      safetyMargin: 4_000,
      inputTokens: 12_000,
    });
    expect(budget.action).toBe("continue");
  });

  test("marks overflow and estimates unicode conservatively", () => {
    expect(
      calculateContextBudget({
        contextCapacity: 10_000,
        outputReserve: 2_000,
        safetyMargin: 1_000,
        inputTokens: 7_001,
      }).action,
    ).toBe("overflow");
    expect(estimateTokens("Halo dunia")).toBeGreaterThan(0);
    expect(estimateTokens("😀😀😀😀")).toBeGreaterThan(estimateTokens("aaaa"));
  });
});
