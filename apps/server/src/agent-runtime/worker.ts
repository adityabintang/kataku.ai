import { randomUUID } from "node:crypto";
import type { AgentRuntimeConfig } from "./config";
import { agentRuntimeConfig } from "./config";
import {
  appendRunEvent,
  claimReadyRun,
  finishRun,
  loadLatestCheckpoint,
  renewLease,
  scheduleRetry,
} from "./queue";
import { classifyProviderFailure, retryDelayMs } from "./retry";
import type { AgentCheckpointState, LeasedRun, TokenUsage } from "./types";

export interface WorkerResult {
  status: "completed" | "failed" | "paused" | "waiting" | "waiting_input" | "cancelled";
  reason: string;
  failureCode?: string;
  usage?: TokenUsage;
}

export type PersistentRunHandler = (
  run: LeasedRun,
  checkpoint: AgentCheckpointState | null,
  signal: AbortSignal,
) => Promise<WorkerResult>;

export class PersistentAgentWorker {
  readonly id: string;
  private active = 0;
  private stopped = false;
  private timer?: ReturnType<typeof setTimeout>;
  private retryAttempts = new Map<string, number>();

  constructor(
    private readonly handler: PersistentRunHandler,
    private readonly config: AgentRuntimeConfig = agentRuntimeConfig,
    workerId = `agent-worker-${randomUUID()}`,
  ) {
    this.id = workerId;
  }

  async pollOnce(): Promise<boolean> {
    if (this.stopped || this.active >= this.config.workerConcurrency) return false;
    const run = await claimReadyRun(this.id, this.config.leaseMs);
    if (!run) return false;
    this.active++;
    void this.execute(run).finally(() => {
      this.active--;
    });
    return true;
  }

  start(): void {
    if (this.stopped) return;
    const poll = async () => {
      if (this.stopped) return;
      try {
        while (this.active < this.config.workerConcurrency && (await this.pollOnce())) {}
      } finally {
        if (!this.stopped) this.timer = setTimeout(poll, this.config.workerPollMs);
      }
    };
    void poll();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
  }

  private async execute(run: LeasedRun): Promise<void> {
    const controller = new AbortController();
    const heartbeat = setInterval(async () => {
      const owned = await renewLease(run, this.config.leaseMs).catch(() => false);
      if (!owned) controller.abort("lease_lost");
    }, this.config.heartbeatMs);
    heartbeat.unref?.();

    try {
      await appendRunEvent(run, "worker.claimed", {
        workerId: this.id,
        leaseVersion: run.leaseVersion,
      });
      const checkpoint = await loadLatestCheckpoint(run);
      const outcome = await this.handler(run, checkpoint, controller.signal);
      if (controller.signal.aborted) return;
      const saved = await finishRun({ run, ...outcome });
      if (saved) this.retryAttempts.delete(run.id);
    } catch (error) {
      if (controller.signal.aborted) return;
      const failure = classifyProviderFailure(error);
      const attempt = this.retryAttempts.get(run.id) ?? 0;
      if (failure.retryable) {
        const delay = retryDelayMs(attempt, {
          retryAfterMs: failure.retryAfterMs,
          maxMs: this.config.retryMaxMs,
        });
        this.retryAttempts.set(run.id, attempt + 1);
        await appendRunEvent(run, "run.retrying", {
          failureCode: failure.code,
          retryAt: new Date(Date.now() + delay).toISOString(),
        });
        await scheduleRetry(run, new Date(Date.now() + delay), failure.code);
      } else {
        await finishRun({
          run,
          status: "failed",
          reason: error instanceof Error ? error.message : String(error),
          failureCode: failure.code,
        });
      }
    } finally {
      clearInterval(heartbeat);
    }
  }
}
