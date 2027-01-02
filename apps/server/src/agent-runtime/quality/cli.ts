import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { Worker } from "node:worker_threads";
import { dataset, development, heldOut } from "./catalog";
import { record, report } from "./eval";
import { BatchQueue, collector, qualityConfig } from "./export";
import { restrictFetch } from "./network";
import { evaluationSpan } from "./observe";
import { type Job, simulate } from "./simulate";

const { values: args } = parseArgs({
  args: process.argv.slice(2),
  options: {
    case: { type: "string" },
    path: { type: "string", default: "inline" },
    repeat: { type: "string", default: "1" },
    "pause-ms": { type: "string", default: "0" },
    timeout: { type: "boolean" },
    collector: { type: "boolean" },
    trace: { type: "boolean" },
    spans: { type: "boolean" },
    eval: { type: "boolean" },
    reset: { type: "boolean" },
    paired: { type: "boolean" },
    held: { type: "boolean" },
  },
});
const config = qualityConfig(process.env);
const repeat = Number(args.repeat);
const pauseMs = Number(args["pause-ms"]);
const fixtures = (args.held ? heldOut : development)
  .filter((f) => !args.case || f.id === args.case)
  .map((f) =>
    !args.timeout || f.id === "timeout"
      ? f
      : {
          ...f,
          expected: {
            ...f.expected,
            statuses: ["failed", ...f.expected.statuses],
            requests: f.expected.requests + 1,
          },
        },
  );
if (
  !fixtures.length ||
  !["inline", "worker"].includes(args.path!) ||
  !Number.isInteger(repeat) ||
  repeat < 1 ||
  repeat > 1000 ||
  !Number.isInteger(pauseMs) ||
  pauseMs < 0 ||
  pauseMs > 60000
)
  throw new Error("Invalid scenario, path, repeat or pause-ms");
if (
  process.env.NODE_ENV === "production" ||
  !/^(false|off|0|no|)$/i.test(process.env.AGENT_SDK_TRACING_ENABLED?.trim() ?? "")
)
  throw new Error("Simulator requires non-production and SDK tracing disabled");

const send = args.collector && collector(process.env);
if (args.collector && !send) throw new Error("Incomplete or non-local FI collector configuration");
restrictFetch(send ? process.env.FI_TRACES_URL : undefined);
const queue = send ? new BatchQueue(send) : undefined;
const offline = new BatchQueue(async () => {
  throw new Error("collector down");
});
const db = new Database(
  args.eval || config.evaluate || args.reset
    ? join(tmpdir(), "kataku-aq-scores-v1.sqlite")
    : ":memory:",
);
if (args.reset) db.run("DROP TABLE IF EXISTS scores");
let worker: Worker | undefined;
type Result = Awaited<ReturnType<typeof simulate>>;
async function run(job: Job): Promise<Result> {
  if (args.path === "inline") return simulate(job);
  for (let attempt = 0; attempt < 2; attempt++) {
    worker ??= new Worker(new URL("./worker.ts", import.meta.url), {
      env: { AGENT_SDK_TRACING_ENABLED: "false", NODE_ENV: "test" },
    });
    const current = worker;
    const value = await new Promise<Result | "stop-after-receipt">((resolve, reject) => {
      current.once("error", reject);
      current.once("message", (value) => {
        current.off("error", reject);
        resolve(value);
      });
      current.postMessage(job);
    });
    if (value !== "stop-after-receipt") return value;
    await current.terminate();
    worker = undefined;
  }
  throw new Error("Repeated worker interruption");
}
function p95(values: number[]) {
  return values.sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1] ?? null;
}
const output = (data: unknown) => console.log(JSON.stringify(data));
output({ dataset, bun: Bun.version, path: args.path, repeat });
try {
  for (const fixture of fixtures) {
    const rows: { trace: boolean; result: Result }[] = [];
    const paired = args.paired;
    for (let i = paired ? -4 : 0; i < repeat; i++) {
      let previous: string | undefined;
      for (const trace of paired
        ? [i % 2 === 0, i % 2 !== 0]
        : [
            !!(
              args.trace ||
              args.spans ||
              queue ||
              config.rate === 1 ||
              fixture.id === "collector-down"
            ),
          ]) {
        const dir = mkdtempSync(join(tmpdir(), "kataku-aq-"));
        try {
          const result = await run({
            fixture,
            dir,
            run: crypto.randomUUID(),
            trace,
            pauseMs,
            timeout: !!args.timeout,
          });
          const { run: runId, spans, first, duration, checkpoints, evidence, resumed } = result;
          const signature = JSON.stringify([evidence, checkpoints]);
          if (previous && previous !== signature) throw new Error("Trace changed fixture result");
          previous = signature;
          if (i < 0) continue;
          const started = performance.now();
          const score =
            args.eval || config.evaluate
              ? record(db, fixture, runId, evidence.statuses.length + Number(resumed), evidence)
              : undefined;
          if (score && spans[0]) {
            spans.push(evaluationSpan(spans[0].traceId, "rules-1", score, started, {
              created_at: new Date().toISOString(),
              mode: fixture.mode,
              organization_id: result.organization_id,
              user_id: result.user_id,
            }));
          }
          for (const span of spans) (fixture.id === "collector-down" ? offline : queue)?.push(span);
          if (score && score.verdict !== fixture.label) process.exitCode = 1;
          if (args.spans) output({ runId, spans });
          rows.push({ trace, result });
          if (repeat === 1)
            output({
              case: fixture.id,
              runId,
              traceId: spans[0]?.traceId,
              spans: spans.length,
              ...evidence,
              resumed,
              checkpoints,
              first,
              duration,
              score,
            });
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      }
    }
    if (repeat > 1 || paired) {
      const metrics = [false, true].map((trace) => {
        const group = rows.filter((r) => r.trace === trace).map((r) => r.result);
        return {
          trace,
          n: group.length,
          ttft: p95(group.flatMap((r) => (r.first === null ? [] : [r.first]))),
          duration: p95(group.map((r) => r.duration)),
          model: p95(group.flatMap((r) => r.timings)),
        };
      });
      const change = (key: "ttft" | "duration") => {
        const before = metrics[0][key],
          after = metrics[1][key];
        return before && after !== null ? Number(((after / before - 1) * 100).toFixed(2)) : null;
      };
      output({
        case: fixture.id,
        p95Ms: metrics,
        changePercent: { ttft: change("ttft"), duration: change("duration") },
      });
    }
  }
  await Promise.all([queue?.flush(), offline.flush()]);
  if (args.eval || config.evaluate) output({ scores: report(db) });
  output({ collector: queue?.counts, simulatedLoss: offline.counts.dropped });
  if (queue && (queue.counts.dropped || queue.counts.rejected)) process.exitCode = 1;
} finally {
  await worker?.terminate();
  db.close();
}
