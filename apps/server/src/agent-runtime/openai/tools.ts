import { tool, type FunctionTool } from "@openai/agents";
import { z } from "zod";
import type { ToolCall } from "../../llm";
import type { AgentRuntimeInput } from "../runtime";
import { recoveryPauseFrom } from "../decisions";

export interface ToolAdapterHooks {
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
            if (
              !callId ||
              !args ||
              typeof args !== "object" ||
              Array.isArray(args) ||
              !validator.safeParse(args).success
            ) {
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
        if (
          !args ||
          typeof args !== "object" ||
          Array.isArray(args) ||
          !validator.safeParse(args).success
        ) {
          throw new Error(`Invalid arguments for tool ${definition.name}`);
        }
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
          output = await input.runTool(call);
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
