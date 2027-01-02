import { test, expect } from "bun:test";
import { compare, PromptVersions, type Measurement } from "./improve";
import { pinnedPrompt } from "./prompts";
import { mergeCheckpoint, normalizeCheckpoint } from "../checkpoint";
test("checkpoint normalization preserves pin and merging cannot change it", () => {
  const original = normalizeCheckpoint({
    objective: "fixture",
    messages: [],
    model: { provider: "scripted", id: "scripted" },
    round: 0,
    promptVersion: "verify-results-v1",
  });
  expect(original.promptVersion).toBe("verify-results-v1");
  expect(mergeCheckpoint(original, { ...original, round: 1 }).promptVersion).toBe(
    "verify-results-v1",
  );
  expect(() => mergeCheckpoint(original, { ...original, promptVersion: "baseline" })).toThrow();
});
test("historical checkpoints keep baseline and saved candidate survives rollback", () => {
  expect(pinnedPrompt(undefined, true, "verify-results-v1").version).toBe("baseline");
  expect(pinnedPrompt("verify-results-v1", true, "baseline").version).toBe("verify-results-v1");
  expect(() => pinnedPrompt("deleted", true)).toThrow();
});
test("comparison holds critical regressions, missing costs and unchanged held targets", () => {
  const row: Measurement = {
    caseId: "x",
    split: "held",
    critical: true,
    cause: "false_success",
    model: "scripted",
    fixture: "aq-1",
    budget: 10,
    pass: false,
    tokens: 5,
    durationMs: 10,
    cost: 0,
  };
  expect(compare([row], [{ ...row, pass: true }], 1).eligible).toBeTrue();
  expect(compare([row], [row], 1).reasons).toContain("held_target_not_improved");
  expect(compare([{ ...row, pass: true }], [row], 1).reasons).toContain("critical_regression");
  expect(compare([row], [{ ...row, pass: true, cost: null }], 1).eligible).toBeFalse();
  expect(() => compare([row], [{ ...row, model: "other" }], 1)).toThrow();
});
test("rollback selects new runs while saved version remains pinned", () => {
  const versions = new PromptVersions();
  versions.register("candidate", "Check actual tool results");
  versions.select("candidate");
  const saved = versions.pin().version;
  versions.select("baseline");
  expect(versions.pin().version).toBe("baseline");
  expect(versions.pin(saved).version).toBe("candidate");
  expect(() => versions.register(saved, "changed")).toThrow();
});
