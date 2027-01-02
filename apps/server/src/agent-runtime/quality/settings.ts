import { AsyncLocalStorage } from "node:async_hooks";
import { z } from "zod";

export const settingsSchema = z.object({
  trace: z.boolean(),
  sampleRate: z.number().min(0).max(1),
  evaluate: z.boolean(),
  protect: z.enum(["off", "monitor", "enforce"]),
}).strict();
export type QualitySettings = z.infer<typeof settingsSchema>;
export const currentQuality = new AsyncLocalStorage<QualitySettings>();

export function agentQuality(saved: unknown): QualitySettings {
  const parsed = settingsSchema.safeParse(saved);
  if (parsed.success) return parsed.data;
  const rate = Number(process.env.KATAKU_TRACE_SAMPLE_RATE);
  const mode = process.env.KATAKU_PROTECT_MODE;
  return {
    trace: process.env.KATAKU_TRACE_ENABLED === "true",
    sampleRate: rate >= 0 && rate <= 1 ? rate : 0,
    evaluate: process.env.KATAKU_EVAL_ENABLED === "true",
    protect: mode === "monitor" || mode === "enforce" ? mode : "off",
  };
}
