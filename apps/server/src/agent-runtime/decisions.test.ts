import { expect, test } from "bun:test";
import { ToolCallError } from "@openai/agents";
import {
  ambiguousMutationResult,
  canonicalArguments,
  operationKey,
  recoveryPauseFrom,
  RunRecoveryPause,
} from "./decisions";

test("operation identity depends on stored step and position, while argument signatures ignore object key order", () => {
  const run = "fixture-run";
  expect(operationKey(run, { step: 1 }, 0)).not.toBe(operationKey(run, { step: 2 }, 0));
  expect(operationKey(run, { step: 1 }, 0)).not.toBe(operationKey(run, { step: 1 }, 1));
  expect(canonicalArguments({ nested: { b: 2, a: 1 }, text: "x" })).toBe(
    canonicalArguments({ text: "x", nested: { a: 1, b: 2 } }),
  );
  expect(canonicalArguments({ values: [1, 2] })).not.toBe(canonicalArguments({ values: [2, 1] }));
});

test("a recovery pause survives SDK ToolCallError and nested error causes", () => {
  const pause = new RunRecoveryPause("operation_uncertain", "Inspect the external effect");
  const sdkError = new ToolCallError("Function dispatch failed", pause);
  expect(recoveryPauseFrom(new Error("Wrapped", { cause: sdkError }))).toBe(pause);
  const cycle: { error?: unknown } = {};
  cycle.error = cycle;
  expect(recoveryPauseFrom(cycle)).toBeUndefined();
});

test("ambiguous mutation errors cannot authorize automatic redispatch", () => {
  for (const name of [
    "workspace_create",
    "command_run",
    "apply_patch",
    "save_document",
    "git_push",
  ]) {
    for (const code of ["backend_error", "timeout", "cancelled"]) {
      expect(
        ambiguousMutationResult({ name }, JSON.stringify({ ok: false, error: { code } })),
      ).toBe(true);
    }
  }
  for (const code of [
    "invalid_input",
    "approval_required",
    "command_denied",
    "patch_conflict",
    "no_workspace",
  ]) {
    expect(
      ambiguousMutationResult(
        { name: "apply_patch" },
        JSON.stringify({ ok: false, error: { code } }),
      ),
    ).toBe(false);
  }
  expect(
    ambiguousMutationResult({ name: "file_read" }, '{"ok":false,"error":{"code":"backend_error"}}'),
  ).toBe(false);
  expect(ambiguousMutationResult({ name: "command_run" }, '{"ok":true,"exitCode":1}')).toBe(false);
});
