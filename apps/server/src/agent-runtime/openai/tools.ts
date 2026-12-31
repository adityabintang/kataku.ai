import { tool, type FunctionTool } from "@openai/agents";
import { z } from "zod";
import { applyPatchSchema } from "../../coding/schemas";
import type { ToolCall } from "../../llm";
import type { AgentRuntimeInput } from "../runtime";
import { recoveryPauseFrom } from "../decisions";

export interface ToolAdapterHooks {
  /** Persist validation failures under the original call ID without dispatching a mutation. */
  rejectPatch?: (call: ToolCall, output: string) => Promise<string>;
  /** Record invalid read-only browser calls without dispatching or preparing approval. */
  rejectBrowser?: (call: ToolCall, output: string) => Promise<string>;
  needsApproval?: (call: ToolCall) => Promise<boolean>;
  before?: (call: ToolCall) => Promise<void>;
  after?: (call: ToolCall, output: string, error?: unknown) => Promise<void>;
}

type SdkToolParameters = Extract<FunctionTool["parameters"], { additionalProperties: true }>;

/** Expose only this run's allowed tools; execution always delegates to Kataku. */
export function createSdkTools(
  input: AgentRuntimeInput,
  hooks: ToolAdapterHooks = {},
): FunctionTool<unknown, SdkToolParameters>[] {
  const names = new Set<string>();
  return input.tools.map((definition) => {
    if (names.has(definition.name)) throw new Error(`Duplicate tool: ${definition.name}`);
    names.add(definition.name);
    if (definition.parameters.type !== "object")
      throw new Error(`Tool ${definition.name} must have an object schema`);
    const parameters = structuredClone({ ...definition.parameters, type: "object" as const });
    const validator = z.fromJSONSchema(parameters);
    const valid = (args: unknown) =>
      validator.safeParse(args).success &&
      (definition.name !== "apply_patch" || applyPatchSchema.safeParse(args).success);
    return tool({
      name: definition.name,
      description: definition.description,
      // SDK non-strict typing assumes additionalProperties:true; keep the actual schema
      // unchanged (including false/omitted) and validate it ourselves before dispatch.
      parameters: parameters as SdkToolParameters,
      strict: false,
      isEnabled: () => input.isToolEnabled?.(definition.name) ?? true,
      // Preserve Kataku's error handling and avoid the SDK's generic success-looking fallback.
      errorFunction: null,
      needsApproval: hooks.needsApproval
        ? async (_context, args, callId) => {
            input.signal?.throwIfAborted();
            if (input.isToolEnabled && !input.isToolEnabled(definition.name))
              throw new Error("Approval tool is unavailable in the current project or workspace");
            if (!callId || !args || typeof args !== "object" || Array.isArray(args)) {
              throw new Error(`Invalid approval arguments for tool ${definition.name}`);
            }
            if (!valid(args)) {
              // Only the rejection path below can handle this call. No proposal is created.
              if (definition.name === "apply_patch" && hooks.rejectPatch) return false;
              if (definition.name === "computer_use") return false;
              throw new Error(`Invalid approval arguments for tool ${definition.name}`);
            }
            return hooks.needsApproval!({
              id: callId,
              name: definition.name,
              arguments: args as Record<string, unknown>,
            });
          }
        : false,
      execute: async (args, _context, details) => {
        input.signal?.throwIfAborted();
        const sdkCall = details?.toolCall;
        if (!sdkCall?.callId || sdkCall.name !== definition.name)
          throw new Error("Tool call identity mismatch");
        if (!args || typeof args !== "object" || Array.isArray(args)) {
          throw new Error(`Invalid arguments for tool ${definition.name}`);
        }
        const invalid = !valid(args);
        const reject = invalid
          ? definition.name === "apply_patch"
            ? hooks.rejectPatch
            : definition.name === "computer_use"
              ? (hooks.rejectBrowser ?? (async (_call: ToolCall, output: string) => output))
              : undefined
          : undefined;
        if (invalid && !reject) throw new Error(`Invalid arguments for tool ${definition.name}`);
        const call: ToolCall = {
          id: sdkCall.callId,
          name: definition.name,
          arguments: args as Record<string, unknown>,
        };
        await hooks.before?.(call);
        if (input.isToolEnabled && !input.isToolEnabled(call.name))
          throw new Error("Tool is unavailable in the current project or workspace");
        input.signal?.throwIfAborted();
        let output: string;
        let failure: unknown;
        try {
          // The closure carries current organization/user/project/workspace permissions.
          // Do not replace this with a direct SDK workspace or service invocation.
          output = reject
            ? await reject(
                call,
                JSON.stringify({
                  ok: false,
                  error: {
                    code: "invalid_input",
                    message:
                      definition.name === "computer_use"
                        ? "No browser action executed. Resubmit computer_use using the advertised schema and only fields for that action. open_url accepts action and url only. fullPage is only for screenshot and must be false. Never submit forms, log in, transfer site files or execute JavaScript."
                        : 'No edits applied. Resubmit apply_patch with only ops (1–50 items). Each item needs type and path. Example: {"ops":[{"type":"replace","path":"file.txt","oldText":"before","newText":"after"}]}. For write include content. For delete use type and path.',
                  },
                }),
              )
            : await input.runTool(call);
        } catch (error) {
          if (recoveryPauseFrom(error)) throw error;
          failure = error;
          output = JSON.stringify({
            ok: false,
            error: {
              code: "backend_error",
              message: error instanceof Error ? error.message : String(error),
            },
          });
        }
        await hooks.after?.(call, output, failure);
        return output;
      },
    });
  });
}
