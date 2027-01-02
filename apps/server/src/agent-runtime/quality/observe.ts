import { createHmac, randomBytes } from "node:crypto";
import { estimateTokens } from "../context";
import { currentQuality } from "./settings";
import type { AgentRuntime, AgentRuntimeInput } from "../runtime";
import { attribute, BatchQueue, collector, qualityConfig, type Sink, type Span } from "./export";

const tools = new Set([
  "apply_patch",
  "ask_clarification",
  "file_read",
  "file_list",
  "file_search",
  "run_shell_command",
  "command_run",
  "save_document",
  "web_search",
  "computer_use",
  "start_project",
  "git_commit",
  "git_push",
  "workspace_create",
  "delegate_to_agent",
]);
const models = new Set([
  "gpt-4o",
  "gpt-4o-mini",
  "gpt-5",
  "gpt-5-mini",
  "gpt-5.1",
  "gpt-5.2",
  "scripted",
]);
const config = qualityConfig(process.env);
const send = config.traceAllowed && collector(process.env);
export const runtimeQueue = send ? new BatchQueue(send) : undefined;

export function identity(tenant: string, run: string, key: string) {
  return createHmac("sha256", key)
    .update(JSON.stringify([tenant, run]))
    .digest("hex")
    .slice(0, 32);
}

const nano = (ms: number) => String(BigInt(Math.round(ms * 1000)) * 1000n);
const id = () => randomBytes(8).toString("hex");
type Attributes = Span["attributes"];
type Pilot = { tenant?: string; rate: number; key?: string; sink?: Sink };

export function sampledTrace(tenant: string, run: string, key: string, rate: number) {
  if (!key || !(rate > 0 && rate <= 1)) return;
  const trace = identity(tenant, run, key);
  return parseInt(trace.slice(0, 8), 16) / 2 ** 32 < rate ? trace : undefined;
}

type Score = { verdict: string; reason: string };
export function evaluationSpan(
  traceId: string,
  evaluator: string,
  result: Score & { checks?: (Score & { rule: string })[] },
  started: number,
  metadata: { created_at: string; mode: string; organization_id: string; user_id: string },
): Span {
  return {
    traceId,
    spanId: id(),
    name: "evaluation",
    startTimeUnixNano: nano(performance.timeOrigin + started),
    endTimeUnixNano: nano(performance.timeOrigin + performance.now()),
    // A failed check is a valid evaluation, not a telemetry error.
    status: { code: 1 },
    attributes: [
      attribute("eval.evaluator", evaluator),
      attribute("eval.verdict", result.verdict),
      attribute("eval.reason", result.reason),
      attribute("eval.checks", JSON.stringify(result.checks ?? [])),
      attribute("eval.created_at", metadata.created_at),
      attribute("eval.mode", metadata.mode),
      attribute("eval.organization_id", metadata.organization_id),
      attribute("eval.user_id", metadata.user_id),
      ...(result.checks ?? []).flatMap(check => [
        attribute(`eval.${check.rule}.verdict`, check.verdict),
        attribute(`eval.${check.rule}.reason`, check.reason),
      ]),
    ],
  };
}

export function observe(
  runtime: AgentRuntime,
  input: AgentRuntimeInput,
  pilot: Pilot = {
    tenant: currentQuality.getStore()?.organizationId ?? config.tenant,
    rate: currentQuality.getStore()?.trace === false ? 0 : currentQuality.getStore()?.sampleRate ?? config.rate,
    key: process.env.FI_SECRET_KEY,
    sink: runtimeQueue?.push,
  },
) {
  const ctx = input.executionContext;
  if (
    !pilot.rate ||
    !pilot.key ||
    !pilot.tenant ||
    !pilot.sink ||
    !ctx?.runId ||
    ctx.organizationId !== pilot.tenant
  )
    return runtime.run(input);
  const trace = sampledTrace(ctx.organizationId, ctx.runId, pilot.key, pilot.rate);
  if (!trace) return runtime.run(input);
  return attempt(runtime, input, trace, pilot.sink);
}

async function attempt(
  runtime: AgentRuntime,
  input: AgentRuntimeInput,
  traceId: string,
  sink: Sink,
) {
  const root = id();
  const start = performance.now();
  let first: number | undefined;
  function emit(name: Span["name"], since: number, status: string, attrs: Attributes = []) {
    try {
      const now = performance.now();
      const failed = status === "failed";
      sink({
        traceId,
        name,
        ...(name === "attempt" ? { spanId: root } : { spanId: id(), parentSpanId: root }),
        startTimeUnixNano: nano(performance.timeOrigin + since),
        endTimeUnixNano: nano(performance.timeOrigin + now),
        attributes: [
          attribute("status", status),
          attribute("duration_ms", now - since),
          ...(failed ? [attribute("error.code", name + "_failed")] : []),
          ...attrs,
        ],
        status: { code: failed ? 2 : 1 },
      });
    } catch {
      /* Telemetry cannot change the result of an operation. */
    }
  }
  async function timed<T>(
    name: Span["name"],
    fn: () => Promise<T>,
    describe?: (value: T) => Attributes,
  ) {
    const since = performance.now();
    let value: T;
    try {
      value = await fn();
    } catch (error) {
      emit(name, since, input.signal?.aborted ? "cancelled" : "failed");
      throw error;
    }
    try {
      emit(name, since, "completed", describe?.(value));
    } catch {
      /* optional metadata */
    }
    return value;
  }
  function tool(name: string, output: string, since: number, replay = false) {
    let status = "completed";
    try {
      const result = JSON.parse(output);
      if (result?.ok === false) status = "failed";
      if (result?.error?.code === "clarification_required") status = "waiting_input";
      if (result?.error?.code === "approval_required") status = "waiting";
      if (result?.error?.code === "approval_denied") status = "denied";
    } catch {
      /* text result */
    }
    if (!replay && (status === "denied" || status === "waiting")) emit("approval", since, status);
    emit("tool", since, replay ? "replayed" : status, [
      attribute(
        "tool",
        tools.has(name) && input.tools.some((t) => t.name === name) ? name : "other",
      ),
    ]);
  }
  const store = input.decisionStore;
  const approval = input.approvalBridge;
  const checkpoint = input.onRoundComplete;
  const wrapped: AgentRuntimeInput = {
    ...input,
    provider: {
      chat: (...args) =>
        timed(
          "model",
          () => input.provider.chat(...args),
          (result) => {
            const attrs = [attribute("model", models.has(args[3]) ? args[3] : "other")];
            const usage = result.usage ?? {
              source: "estimated",
              inputTokens: estimateTokens(JSON.stringify(args[0]) + JSON.stringify(args[1])),
              outputTokens: estimateTokens(
                result.content + (result.reasoning ?? "") + JSON.stringify(result.toolCalls),
              ),
            };
            if (usage && (usage.source === "provider" || usage.source === "estimated")) {
              attrs.push(attribute("tokens.source", usage.source));
              for (const key of ["inputTokens", "outputTokens", "totalTokens"] as const) {
                const n = usage[key];
                if (n !== undefined && Number.isSafeInteger(n) && n >= 0)
                  attrs.push(attribute(key, n));
              }
            }
            return attrs;
          },
        ),
    },
    onModelText: async (delta) => {
      if (delta) first ??= performance.now() - start;
      await input.onModelText?.(delta);
    },
    onModelResult: async (result, ms) => {
      if (result.replayed) emit("model", performance.now(), "replayed");
      await input.onModelResult?.(result, ms);
    },
    onRoundComplete: checkpoint && ((...args) => timed("checkpoint", () => checkpoint(...args))),
    approvalBridge: approval && {
      requiresApproval: (call) => approval.requiresApproval(call),
      prepare: (call) => timed("approval", () => approval.prepare(call)),
      resolve: (call, decision) => timed("approval", () => approval.resolve(call, decision)),
    },
    decisionStore: store && {
      loadPending: () => timed("recovery", () => store.loadPending()),
      save: (...args) => store.save(...args),
      complete: (decision) => store.complete(decision),
      async execute(...args) {
        const since = performance.now();
        try {
          const result = await store.execute(...args);
          if (!args[5]) tool(args[2].name, result.output, since, result.replayed);
          return result;
        } catch (error) {
          emit(args[5] ? "approval" : "tool", since, "failed");
          throw error;
        }
      },
    },
    runTool:
      store && runtime.name === "openai-agents"
        ? input.runTool
        : async (call) => {
            const since = performance.now();
            try {
              const output = await input.runTool(call);
              tool(call.name, output, since);
              return output;
            } catch (error) {
              emit("tool", since, "failed");
              throw error;
            }
          },
  };
  let status = "failed";
  try {
    const result = await runtime.run(wrapped);
    status = result.status;
    return result;
  } finally {
    emit("attempt", start, status, [
      attribute("mode", input.mode === "agent" || input.mode === "plan" ? input.mode : "chat"),
      attribute("runtime", runtime.name === "openai-agents" ? "openai-agents@0.25.0" : "legacy"),
      attribute("prompt.version", "baseline"),
      attribute("policy.version", currentQuality.getStore()?.protect ?? "off"),
      ...(first === undefined ? [] : [attribute("ttft_ms", first)]),
    ]);
  }
}
