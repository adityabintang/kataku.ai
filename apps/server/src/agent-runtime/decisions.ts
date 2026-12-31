import type { LLMMessage, LLMResult, ToolCall } from "../llm";
import type { AgentRuntimeName } from "./runtime";

export interface RunDecision {
  id: string;
  step: number;
  messages: LLMMessage[];
  result: LLMResult;
}

export interface RunOperationOwner {
  id: string;
  runtime: AgentRuntimeName;
  organizationId: string;
  userId: string;
  agentId: string;
  conversationId: string;
  leaseOwner: string | null;
  leaseVersion: number;
}

export interface RunDecisionStore {
  loadPending(): Promise<RunDecision | null>;
  save(result: LLMResult, messages: LLMMessage[]): Promise<RunDecision>;
  execute(
    decision: RunDecision,
    position: number,
    call: ToolCall,
    invoke: () => Promise<string>,
    capture?: () => ToolRecoveryState,
    phase?: "approval-preview",
  ): Promise<{ output: string; replayed: boolean; recoveryState?: ToolRecoveryState }>;
  complete(decision: RunDecision): Promise<void>;
}

export interface ToolRecoveryState {
  outputRevisionIds?: string[];
  documentBases?: string[];
  projectId?: string;
  workspaceId?: string;
}

/** Fatal to dispatch: SDK error wrappers must not turn an uncertain operation into a model retry. */
export class RunRecoveryPause extends Error {
  constructor(
    readonly code: "operation_uncertain" | "operation_mismatch" | "lease_lost",
    message: string,
  ) {
    super(message);
    this.name = "RunRecoveryPause";
  }
}

export function recoveryPauseFrom(error: unknown): RunRecoveryPause | undefined {
  const visited = new Set<unknown>();
  const pending = [error];
  while (pending.length) {
    const current = pending.pop();
    if (!current || typeof current !== "object" || visited.has(current)) continue;
    if (current instanceof RunRecoveryPause) return current;
    visited.add(current);
    if ("cause" in current) pending.push(current.cause);
    // Agents SDK ToolCallError keeps the underlying exception in .error.
    if ("error" in current) pending.push(current.error);
  }
  return undefined;
}

export function canonicalArguments(value: unknown): string {
  const sort = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(sort);
    if (item && typeof item === "object") {
      return Object.fromEntries(
        Object.keys(item)
          .sort()
          .map((key) => [key, sort((item as Record<string, unknown>)[key])]),
      );
    }
    return item;
  };
  const serialized = JSON.stringify(value);
  if (serialized === undefined) throw new Error("Operation arguments must be JSON-compatible");
  return JSON.stringify(sort(JSON.parse(serialized)));
}

export function operationKey(
  runId: string,
  decision: Pick<RunDecision, "step">,
  position: number,
): string {
  if (
    !Number.isSafeInteger(decision.step) ||
    decision.step < 1 ||
    !Number.isSafeInteger(position) ||
    position < 0
  ) {
    throw new Error("Operation requires a persisted positive step and non-negative position");
  }
  return `${runId}:${decision.step}:${position}`;
}

const mutatingTools = new Set([
  "workspace_create",
  "workspace_open",
  "workspace_stop",
  "workspace_destroy",
  "apply_patch",
  "command_run",
  "run_shell_command",
  "git_commit",
  "git_push",
  "start_project",
  "save_document",
  "save_output_file",
]);

/** A transport error is not evidence that a mutation did not happen. */
export function ambiguousMutationResult(call: Pick<ToolCall, "name">, output: string): boolean {
  if (!mutatingTools.has(call.name)) return false;
  try {
    const result = JSON.parse(output);
    return (
      result?.ok === false && ["backend_error", "timeout", "cancelled"].includes(result.error?.code)
    );
  } catch {
    return false;
  }
}
