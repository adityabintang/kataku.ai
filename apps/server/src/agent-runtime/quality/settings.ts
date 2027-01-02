import { AsyncLocalStorage } from "node:async_hooks";
import { z } from "zod";

const legacySettings = z.object({
  trace: z.boolean(),
  sampleRate: z.number().min(0).max(1),
  evaluate: z.boolean(),
  protect: z.enum(["off", "monitor", "enforce"]),
}).strict();
const ruleId = z.enum(["synthetic-secret", "synthetic-output", "destructive-shell"]);
const storedSettings = legacySettings.extend({ rules: z.array(ruleId).max(3) });
export const settingsSchema = storedSettings.refine(
  s => new Set(s.rules).size === s.rules.length && (s.protect !== "enforce" || s.rules.length > 0),
);
export type QualitySettings = z.infer<typeof settingsSchema>;
export const currentQuality = new AsyncLocalStorage<QualitySettings & { organizationId: string }>();

export function agentQuality(saved: unknown, organizationId: string): QualitySettings {
  const parsed = storedSettings.safeParse(saved);
  if (parsed.success) return parsed.data;
  const previous = legacySettings.safeParse(saved);
  const rate = Number(process.env.KATAKU_TRACE_SAMPLE_RATE);
  const mode = process.env.KATAKU_PROTECT_MODE;
  const defaults = new Set(process.env.KATAKU_PROTECT_RULES?.split(",").map(id => id.trim()));
  // The old form saved trace=true even when its checkbox was locked outside the pilot.
  return {
    trace: organizationId === process.env.KATAKU_SYNTHETIC_ORG_ID?.trim() &&
      (previous.data?.trace ?? process.env.KATAKU_TRACE_ENABLED === "true"),
    sampleRate: previous.data?.sampleRate ?? (rate >= 0 && rate <= 1 ? rate : 0),
    evaluate: previous.data?.evaluate ?? process.env.KATAKU_EVAL_ENABLED === "true",
    protect: previous.data?.protect ?? (mode === "monitor" || mode === "enforce" ? mode : "off"),
    rules: ruleId.options.filter(id => defaults.has(id)),
  };
}
