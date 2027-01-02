import { qualityControl } from "./control";
export type Span = {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: "attempt" | "model" | "tool" | "checkpoint" | "approval" | "recovery" | "evaluation";
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  status: { code: number };
  attributes: ReturnType<typeof attribute>[];
};

export function attribute(key: string, value: string | number) {
  return {
    key,
    value: typeof value === "number" ? { doubleValue: value } : { stringValue: value },
  };
}

type Env = Record<string, string | undefined>;
export function qualityConfig(env: Env) {
  const rate = Number(env.KATAKU_TRACE_SAMPLE_RATE);
  const pilot =
    env.NODE_ENV !== "production" &&
    /^(false|off|0|no|)$/i.test(env.AGENT_SDK_TRACING_ENABLED?.trim() ?? "");
  return {
    traceAllowed: pilot,
    tenant: pilot ? env.KATAKU_SYNTHETIC_ORG_ID?.trim() : undefined,
    rate: pilot && env.KATAKU_TRACE_ENABLED === "true" && rate > 0 && rate <= 1 ? rate : 0,
    evaluate: qualityControl.evaluating && pilot && env.KATAKU_EVAL_ENABLED === "true",
    protect: "off" as const,
  };
}

// Pilot only. Never follow a redirect carrying ingestion credentials.
export function collector(env: Env) {
  try {
    const project = env.FI_PROJECT_NAME?.trim();
    const api = env.FI_API_KEY?.trim();
    const secret = env.FI_SECRET_KEY?.trim();
    if (!project || !api || !secret || !env.FI_BASE_URL || !env.FI_TRACES_URL) return;
    const base = new URL(env.FI_BASE_URL);
    const url = new URL(env.FI_TRACES_URL);
    if (
      base.origin === url.origin ||
      url.port === "8000" ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
      !["http:", "https:"].includes(url.protocol) ||
      !["/", "/v1/traces", "/tracer/v1/traces"].includes(url.pathname)
    )
      return;
    if (url.pathname === "/") url.pathname = "/v1/traces";
    return async (spans: Span[]) => {
      const response = await fetch(url, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(2000),
        headers: { "Content-Type": "application/json", "X-Api-Key": api, "X-Secret-Key": secret },
        body: JSON.stringify({
          resourceSpans: [
            {
              resource: {
                attributes: [
                  attribute("service.name", "kataku"),
                  attribute("project_name", project),
                ],
              },
              scopeSpans: [{ scope: { name: "kataku.agent" }, spans }],
            },
          ],
        }),
      });
      if (!response.ok) {
        await response.body?.cancel();
        return { status: response.status, rejected: spans.length };
      }
      const body = await response.text();
      const rejected = Number(body ? (JSON.parse(body).partialSuccess?.rejectedSpans ?? 0) : 0);
      return {
        status: response.status,
        rejected:
          Number.isSafeInteger(rejected) && rejected >= 0
            ? Math.min(spans.length, rejected)
            : spans.length,
      };
    };
  } catch {
    return;
  }
}

export type Sink = (span: Span) => void;
export class BatchQueue {
  readonly counts = { accepted: 0, dropped: 0, rejected: 0, timeout: 0, quota: 0, unavailable: 0 };
  private pending: Span[] = [];
  private timer?: ReturnType<typeof setTimeout>;
  private active?: Promise<void>;

  constructor(
    private send: NonNullable<ReturnType<typeof collector>>,
    private capacity = 512,
  ) {}

  push: Sink = (span) => {
    if (!qualityControl.exporting) {
      this.counts.dropped++;
      return;
    }
    if (this.pending.length >= this.capacity) {
      this.counts.dropped++;
      return;
    }
    this.pending.push(span);
    if (!this.timer && !this.active) this.timer = setTimeout(() => void this.flush(), 100);
  };

  flush() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.active ??= this.drain().finally(() => {
      this.active = undefined;
      if (this.pending.length) void this.flush();
    });
    return this.active;
  }

  private async drain() {
    while (this.pending.length) {
      if (!qualityControl.exporting) {
        this.counts.dropped += this.pending.length;
        this.pending = [];
        return;
      }
      const batch = this.pending.splice(0, 64);
      try {
        const { status, rejected } = await this.send(batch);
        this.counts.accepted += batch.length - rejected;
        this.counts.rejected += rejected;
        if (status === 429) this.counts.quota += batch.length;
        if (status === 503) this.counts.unavailable += batch.length;
      } catch (error) {
        this.counts.dropped += batch.length;
        if (error instanceof Error && error.name === "TimeoutError")
          this.counts.timeout += batch.length;
      }
    }
  }
}
