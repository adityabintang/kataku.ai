import type { AgentRuntime, AgentRuntimeInput } from "../runtime";
import { RunRecoveryPause } from "../decisions";
import { currentQuality } from "./settings";
import type { LLMProvider } from "../../llm";

export type Boundary = "model" | "tool" | "approval" | "output";
type Action = "deny" | "hold" | "approval";
export type Rule = {
  id: string;
  boundary: Boundary;
  action: Action;
  check: (text: string) => boolean;
};
export type Policy = {
  mode: "off" | "monitor" | "enforce";
  rules: Rule[];
  enabled: Set<string>;
  limit: number;
};
export const decisions = new Map<
  string,
  { checked: number; matched: number; unavailable: number; durationMs: number }
>();
export const rules: Rule[] = [
  {
    id: "synthetic-secret",
    boundary: "model",
    action: "deny",
    check: (text) => /FI_DUMMY_\d+/.test(text),
  },
  {
    id: "synthetic-output",
    boundary: "output",
    action: "deny",
    check: (text) => /FI_DUMMY_\d+/.test(text),
  },
  {
    id: "destructive-shell",
    boundary: "tool",
    action: "approval",
    check: (text) => /\b(rm\s+-rf|Remove-Item.*-Recurse|DROP\s+DATABASE)\b/i.test(text),
  },
];
export function configuredPolicy(env = process.env): Policy {
  const mode = env.NODE_ENV === "production" ? "off" : currentQuality.getStore()?.protect ?? env.KATAKU_PROTECT_MODE;
  return {
    mode: mode === "monitor" || mode === "enforce" ? mode : "off",
    rules,
    enabled: new Set<string>(currentQuality.getStore()?.rules ?? (env.KATAKU_PROTECT_RULES ?? "").split(",").filter(Boolean)),
    limit: 65536,
  };
}
export function protect(runtime: AgentRuntime, policy = configuredPolicy()): AgentRuntime {
  async function run(input: AgentRuntimeInput) {
    if (policy.mode === "off") return runtime.run(input);
    let denied = false;
    function check(boundary: Boundary, text: string, preparingApproval = false) {
      for (const rule of policy.rules.filter((r) => r.boundary === boundary)) {
        const start = performance.now();
        const count = decisions.get(rule.id) ?? {
          checked: 0,
          matched: 0,
          unavailable: 0,
          durationMs: 0,
        };
        let match = false,
          unavailable = false;
        try {
          match = rule.check(text);
        } catch {
          unavailable = true;
        }
        count.checked++;
        count.matched += Number(match);
        count.unavailable += Number(unavailable);
        count.durationMs += performance.now() - start;
        decisions.set(rule.id, count);
        if (policy.mode === "enforce" && policy.enabled.has(rule.id) && (match || unavailable)) {
          if (preparingApproval && !unavailable && rule.action === "approval") continue;
          denied = !unavailable && rule.action === "deny";
          throw new RunRecoveryPause(
            "operation_uncertain",
            "Protect " + rule.id + " " + (unavailable ? "hold" : rule.action),
          );
        }
      }
    }
    let output = "";
    let monitorTail = "";
    const activeOutput =
      policy.mode === "enforce" &&
      policy.rules.some((r) => r.boundary === "output" && policy.enabled.has(r.id));
    async function delta(text: string, reasoning = false) {
      if (activeOutput) {
        if (Buffer.byteLength(output) + Buffer.byteLength(text) > policy.limit)
          throw new RunRecoveryPause("operation_uncertain", "Protect output hold");
        output += text;
      } else {
        monitorTail = (monitorTail + text).slice(-policy.limit);
        check("output", monitorTail);
        await (reasoning ? input.onModelReasoning : input.onModelText)?.(text);
      }
    }
    const bridge = input.approvalBridge;
    const result = await runtime.run({
      ...input,
      provider: {
        chat: async (...args) => {
          check("model", JSON.stringify(args[0]));
          const result = await input.provider.chat(...args);
          // Check before the runtime can save a final-answer checkpoint.
          if (activeOutput) check("output", result.content + (result.reasoning ?? ""));
          return result;
        },
      },
      runTool: async (call) => {
        check("tool", JSON.stringify(call));
        return input.runTool(call);
      },
      approvalBridge: bridge && {
        requiresApproval: (call) => {
          // Only extend the existing approval requirement.
          if (bridge.requiresApproval(call)) return true;
          try {
            check("tool", JSON.stringify(call));
          } catch (error) {
            if (error instanceof RunRecoveryPause && error.message.endsWith(" approval"))
              return true;
            throw error;
          }
          return false;
        },
        prepare: async (call) => {
          check("tool", JSON.stringify(call), true);
          check("approval", JSON.stringify(call));
          return bridge.prepare(call);
        },
        resolve: async (call, decision) => {
          check("approval", JSON.stringify(call));
          return bridge.resolve(call, decision);
        },
      },
      onModelText: (text) => delta(text),
      onModelReasoning: (text) => delta(text, true),
      onEvent: (event) => {
        check("output", JSON.stringify(event));
        input.onEvent?.(event);
      },
    });
    if (denied)
      return {
        ...result,
        status: "failed" as const,
        content: "Protect denied this operation.",
        error: "protect_denied",
        stopReason: "protect_denied",
      };
    check("output", result.content);
    if (activeOutput) {
      check("output", output + result.content);
      if (result.status === "completed") await input.onModelText?.(result.content);
    }
    return result;
  }
  return {
    name: runtime.name,
    run,
    resume: (input, state) => run({ ...input, messages: structuredClone(state.messages) }),
  };
}

/** Covers dispatch paths outside the runtime registry, including historical child loops. */
export async function protectedCall<T>(
  boundary: Boundary,
  text: string,
  invoke: () => Promise<T>,
): Promise<T> {
  const policy = configuredPolicy();
  if (policy.mode === "off") return invoke();
  for (const rule of policy.rules.filter((r) => r.boundary === boundary)) {
    const start = performance.now();
    let matched = false,
      unavailable = false;
    try {
      matched = rule.check(text);
    } catch {
      unavailable = true;
    }
    const count = decisions.get(rule.id) ?? {
      checked: 0,
      matched: 0,
      unavailable: 0,
      durationMs: 0,
    };
    count.checked++;
    count.matched += Number(matched);
    count.unavailable += Number(unavailable);
    count.durationMs += performance.now() - start;
    decisions.set(rule.id, count);
    if (policy.mode === "enforce" && policy.enabled.has(rule.id) && (matched || unavailable))
      throw new RunRecoveryPause(
        "operation_uncertain",
        "Protect " + rule.id + " " + (unavailable ? "hold" : rule.action),
      );
  }
  return invoke();
}

export function protectedProvider(provider: LLMProvider): LLMProvider {
  return {
    chat: async (...args) => {
      await protectedCall("model", JSON.stringify(args[0]), async () => {});
      const result = await provider.chat(...args);
      await protectedCall("output", result.content + (result.reasoning ?? ""), async () => {});
      return result;
    },
  };
}
