import { z } from "zod";
import { decryptSecret, encryptSecret } from "../crypto";
import { RunRecoveryPause } from "./decisions";
import { parseRuntimeName, type AgentRuntimeName } from "./runtime";
import type { AgentCheckpointState } from "./types";

const optionalText = z
  .string()
  .nullish()
  .transform((value) => value ?? undefined);
const strings = z.array(z.string());
// Persist data, never an agent/provider/context/connection object. Tool arguments
// and message content remain user data; do not redact or reinterpret their keys.
const checkpointSchema = z.object({
  promptVersion: optionalText,
  schemaVersion: z.literal(2).optional(),
  runtime: z.enum(["legacy", "openai-agents"]).optional(),
  sdkVersion: optionalText,
  serializedRunState: optionalText,
  resumeStrategy: z.enum(["history", "run-state"]).optional(),
  objective: z.string(),
  messages: z.array(
    z.object({
      role: z.enum(["system", "user", "assistant", "tool"]),
      content: z.string(),
      name: optionalText,
      toolCallId: optionalText,
      toolCalls: z
        .array(
          z.object({
            id: z.string(),
            name: z.string(),
            arguments: z.record(z.string(), z.json()),
          }),
        )
        .optional(),
    }),
  ),
  summary: z
    .object({
      objective: z.string(),
      instructions: strings,
      decisions: strings,
      completedTasks: strings,
      pendingTasks: strings,
      importantFiles: strings,
      unresolvedErrors: strings,
      testResults: strings,
      nextActions: strings,
    })
    .optional(),
  mode: z.enum(["plan", "agent"]).optional(),
  telegramOrigin: z
    .object({
      channelId: z.uuid(),
      pairingId: z.uuid(),
      chatId: z
        .string()
        .regex(/^-?\d+$/)
        .optional(),
    })
    .optional(),
  model: z.object({ provider: z.string(), id: z.string(), baseUrl: optionalText }),
  reasoningEffort: z.enum(["auto", "none", "low", "medium", "high", "max"]).optional(),
  round: z.number().int().nonnegative(),
  partialContent: optionalText,
  activeToolCallId: optionalText,
  workspaceId: optionalText,
  projectRevision: optionalText,
  referenceRevisionIds: strings.optional(),
  documentBases: strings.optional(),
  outputRevisionIds: strings.optional(),
  sdkSessionItems: z.array(z.json()).optional(),
  finalAnswer: z.string().min(1).optional(),
});

export function normalizeCheckpoint(
  value: unknown,
  expectedRuntime?: AgentRuntimeName,
): AgentCheckpointState {
  const result = checkpointSchema.safeParse(value);
  if (!result.success)
    throw new RunRecoveryPause(
      "operation_mismatch",
      "Checkpoint data or schema is incompatible; recovery requires review.",
    );
  const state = result.data as AgentCheckpointState;
  const runtime = parseRuntimeName(state.runtime ?? "legacy");
  if (expectedRuntime && runtime !== expectedRuntime) {
    throw new RunRecoveryPause(
      "operation_mismatch",
      "Checkpoint runtime does not match its owning run.",
    );
  }
  if (runtime === "openai-agents" && state.schemaVersion !== 2) {
    throw new RunRecoveryPause("operation_mismatch", "SDK checkpoint requires schema version 2.");
  }
  return state;
}

export function encodeCheckpoint(state: AgentCheckpointState): string {
  return encryptSecret(JSON.stringify(normalizeCheckpoint(state)));
}

export function decodeCheckpoint(
  encrypted: string,
  expectedRuntime?: AgentRuntimeName,
): AgentCheckpointState {
  try {
    return normalizeCheckpoint(JSON.parse(decryptSecret(encrypted)), expectedRuntime);
  } catch (error) {
    if (error instanceof RunRecoveryPause) throw error;
    throw new RunRecoveryPause(
      "operation_mismatch",
      "The encrypted checkpoint cannot be read; recovery requires review.",
    );
  }
}

/** A round updates history/progress without dropping summary, revisions or recovery context. */
export function mergeCheckpoint(
  previous: AgentCheckpointState | undefined,
  update: AgentCheckpointState,
): AgentCheckpointState {
  if(previous?.promptVersion && update.promptVersion && previous.promptVersion!==update.promptVersion)
    throw new RunRecoveryPause("operation_mismatch","A resumed run cannot change prompt version.");
  const defined = Object.fromEntries(
    Object.entries(update).filter(([, value]) => value !== undefined),
  );
  const merged = { ...previous, ...defined } as AgentCheckpointState;
  if (update.resumeStrategy === "history") {
    delete merged.serializedRunState;
    // A normalized round is a newer boundary than the last SDK session commit.
    delete merged.sdkSessionItems;
  }
  return normalizeCheckpoint(merged);
}
