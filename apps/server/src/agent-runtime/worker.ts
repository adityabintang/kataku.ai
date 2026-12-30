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
  releaseRunLease,
  releaseExpiredSettledLeases,
} from "./queue";
import { classifyProviderFailure, retryDelayMs } from "./retry";
import type { AgentCheckpointState, LeasedRun, TokenUsage } from "./types";
import { recoverPendingApprovalResults } from "../coding/approval-results";
import { recoverPendingApprovalExecutions } from "../coding/approval-execution";
import { recoverExpiredApprovalReviews } from "../coding/approval-expiry";
import { recoveryPauseFrom } from "./decisions";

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
  private started = false;
  private timer?: ReturnType<typeof setTimeout>;
  private lastApprovalRecovery = 0;
  private telegramRecovery?: Promise<void>;
  private polling = false;
  private attempts = new Map<LeasedRun, AbortController>();
  private tasks = new Set<Promise<void>>();

  constructor(
    private readonly handler: PersistentRunHandler,
    private readonly config: AgentRuntimeConfig = agentRuntimeConfig,
    workerId = `agent-worker-${randomUUID()}`,
    private readonly claimRun = claimReadyRun,
  ) {
    this.id = workerId;
  }

  async pollOnce(): Promise<boolean> {
    if (this.stopped || this.polling) return false;
    this.polling = true;
    try {
      await this.recoverApprovalsIfDue();
      if (this.stopped || this.active >= this.config.workerConcurrency) return false;
      const run = await this.claimRun(this.id, this.config.leaseMs);
      if (!run) return false;
      void this.runClaimed(run).catch(() =>
        console.warn("Claimed run could not start; its lease remains recoverable."),
      );
      return true;
    } finally {
      this.polling = false;
    }
  }

  async runClaimed(run: LeasedRun): Promise<void> {
    if (this.stopped || this.active >= this.config.workerConcurrency) {
      await releaseRunLease(run);
      return;
    }
    this.active++;
    const task = this.execute(run);
    this.tasks.add(task);
    try {
      await task;
    } catch {
      console.warn(
        "Agent worker attempt could not be finalized; lease recovery will reconcile it.",
      );
    } finally {
      this.tasks.delete(task);
      this.active--;
    }
  }

  private async recoverApprovalsIfDue() {
    if (Date.now() - this.lastApprovalRecovery >= 1_000) {
      this.lastApprovalRecovery = Date.now();
      await releaseExpiredSettledLeases().catch(() =>
        console.warn("Published run lease recovery failed"),
      );
      await recoverExpiredApprovalReviews().catch(() =>
        console.warn("Approval review expiry recovery failed"),
      );
      await recoverPendingApprovalExecutions().catch(() =>
        console.warn("Approval execution recovery failed"),
      );
      await recoverPendingApprovalResults().catch(() =>
        console.warn("Approval result recovery failed"),
      );
      if (!this.telegramRecovery && !this.stopped) {
        this.telegramRecovery = import("../telegram")
          .then(module => module.recoverTelegramReplies())
          .catch(() => console.warn("Telegram reply recovery failed"))
          .finally(() => { this.telegramRecovery = undefined; });
      }
    }
  }

  start(): void {
    if (this.stopped || this.started) return;
    this.started = true;
    const poll = async () => {
      if (this.stopped) return;
      try {
        await this.recoverApprovalsIfDue();
        while (this.active < this.config.workerConcurrency && (await this.pollOnce())) {}
      } catch {
        console.warn("Agent worker polling failed; the next poll will retry.");
      } finally {
        if (!this.stopped) this.timer = setTimeout(poll, this.config.workerPollMs);
      }
    };
    void poll();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    const attempts = [...this.attempts];
    for (const [, controller] of attempts) controller.abort("worker_shutdown");
    // Revoke the old attempt before another worker can claim it. SDK recovery
    // checks pending operation receipts before any new dispatch. Legacy work
    // pauses for review rather than automatically repeating an interrupted tool.
    await Promise.allSettled(
      attempts.map(([run]) =>
        run.runtime === "openai-agents"
          ? releaseRunLease(run)
          : finishRun({ run, status: "paused", reason: "worker_shutdown" }),
      ),
    );
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.allSettled([...this.tasks, this.telegramRecovery]),
        new Promise<void>((resolve) => {
          timeout = setTimeout(resolve, 5_000);
        }),
      ]);
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }

  private async execute(run: LeasedRun): Promise<void> {
    const controller = new AbortController();
    this.attempts.set(run, controller);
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
      // A heartbeat can observe committed waiting/terminal state just before
      // release. SQL still requires the exact owner/version and matching outcome.
      await finishRun({ run, ...outcome });
    } catch (error) {
      if (controller.signal.aborted) return;
      const recovery = recoveryPauseFrom(error);
      if (recovery) {
        await finishRun({
          run,
          status: "paused",
          reason: recovery.message,
          failureCode: recovery.code,
        });
        return;
      }
      const failure = classifyProviderFailure(error);
      const attempt = run.providerRetryCount ?? 0;
      if (failure.retryable && attempt < this.config.fastRetryLimit) {
        const delay = retryDelayMs(attempt, {
          retryAfterMs: failure.retryAfterMs,
          maxMs: this.config.retryMaxMs,
          baseMs: this.config.retryBaseMs,
        });
        await scheduleRetry(
          run,
          new Date(Date.now() + delay),
          failure.code,
          this.config.fastRetryLimit,
        );
      } else {
        await finishRun({
          run,
          status: "failed",
          reason: failure.retryable
            ? "provider_retry_exhausted"
            : error instanceof Error
              ? error.message
              : String(error),
          failureCode: failure.code,
        });
      }
    } finally {
      this.attempts.delete(run);
      clearInterval(heartbeat);
    }
  }
}
