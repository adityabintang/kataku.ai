import { AlertCircle, Check, ChevronDown, Clock, LoaderCircle, Terminal } from "lucide-react";
import { useEffect, useState } from "react";

export type ActivityStep = {
  toolName?: string;
  detail?: string;
  output?: string;
  error?: string;
  status?: string;
  exitCode?: number;
  durationMs?: number;
  at?: string;
  toolCallId?: string;
};

export type CodingRun = {
  id: string;
  conversationId?: string;
  agentId?: string;
  status: string;
  rounds?: number;
  error?: string | null;
  createdAt?: string;
  completedAt?: string | null;
  assistantMessageId?: string | null;
  retryAt?: string | null;
  lastProgressAt?: string | null;
  completionReason?: string | null;
  failureCode?: string | null;
  checkpointVersion?: number;
  compactionCount?: number;
  recoveryCount?: number;
  canResume?: boolean;
  events?: Array<{
    type: string;
    toolName?: string;
    toolCallId?: string;
    status?: string;
    detail?: string;
    output?: string;
    error?: string;
    exitCode?: number;
    durationMs?: number;
    at?: string;
  }>;
};

const TOOL_LABELS: Record<string, string> = {
  apply_patch: "Mengubah file",
  ask_clarification: "Meminta klarifikasi",
  command_run: "Menjalankan perintah",
  file_list: "Membaca daftar file",
  file_read: "Membaca file",
  file_search: "Mencari di file",
  git_commit: "Membuat commit",
  git_diff: "Memeriksa perubahan",
  git_push: "Mengirim perubahan",
  git_status: "Memeriksa status Git",
  read_document: "Membaca dokumen",
  save_document: "Menyimpan dokumen",
  save_output_file: "Menyimpan file",
  start_project: "Menyiapkan proyek",
  workspace_create: "Menyiapkan workspace",
  workspace_destroy: "Menghapus workspace",
  workspace_open: "Membuka workspace",
  workspace_stop: "Menghentikan workspace",
};

function labelFor(name?: string): string {
  return (name && TOOL_LABELS[name]) || name || "Menjalankan langkah";
}

function statusLabel(status?: string): string {
  if (status === "queued") return "dalam antrean";
  if (status === "retrying") return "mencoba kembali";
  if (status === "waiting_input") return "menunggu jawaban";
  if (status === "paused") return "dijeda";
  if (status === "cancelled") return "dihentikan";
  if (status === "waiting") return "menunggu";
  if (status === "rejected") return "ditolak";
  if (status === "expired") return "kedaluwarsa";
  if (status === "approval_required") return "menunggu persetujuan";
  if (status === "running") return "sedang berjalan";
  if (status === "failed") return "gagal";
  if (status === "done") return "selesai";
  return status ?? "selesai";
}

function StatusIcon({ status }: { status?: string }) {
  if (["running", "retrying"].includes(status ?? "")) {
    return <LoaderCircle className="chat-activity-icon is-running" size={14} aria-hidden="true" />;
  }
  if (["queued", "waiting", "waiting_input", "approval_required", "paused"].includes(status ?? "")) {
    return <Clock className="chat-activity-icon is-waiting" size={14} aria-hidden="true" />;
  }
  if (status === "failed") {
    return <AlertCircle className="chat-activity-icon is-error" size={14} aria-hidden="true" />;
  }
  if (status === "approval_required") {
    return <Clock className="chat-activity-icon is-waiting" size={14} aria-hidden="true" />;
  }
  return <Check className="chat-activity-icon is-done" size={14} aria-hidden="true" />;
}

export function stepsFromRun(run: CodingRun): ActivityStep[] {
  const steps = new Map<string, ActivityStep>();
  let sequence = 0;
  for (const event of run.events ?? []) {
    if (event.type !== "tool_started" && event.type !== "tool_finished") continue;
    const key = event.toolCallId ?? `${event.toolName ?? "tool"}-${sequence++}`;
    const previous = steps.get(key);
    if (event.type === "tool_started") {
      steps.set(key, {
        toolName: event.toolName,
        detail: event.detail,
        status: "running",
        at: event.at,
        toolCallId: event.toolCallId,
      });
    } else {
      steps.set(key, {
        ...previous,
        toolName: event.toolName ?? previous?.toolName,
        detail: previous?.detail,
        output: event.output,
        error: event.error,
        status: event.status ?? "done",
        exitCode: event.exitCode,
        durationMs: event.durationMs,
        at: event.at ?? previous?.at,
        toolCallId: event.toolCallId,
      });
    }
  }
  const list = [...steps.values()];
  if (run.status === "running") return list;
  return list.map((step) => (step.status === "running" ? { ...step, status: "done" } : step));
}

function formatDuration(ms?: number): string | null {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return null;
  if (ms < 1000) return `${Math.round(ms)} md`;
  return `${(ms / 1000).toFixed(1).replace(".", ",")} dtk`;
}

function StepRow({ step }: { step: ActivityStep }) {
  const [open, setOpen] = useState(false);
  const detail =
    step.toolName === "apply_patch" || step.status === "approval_required"
      ? undefined
      : (step.output ?? step.error);
  const duration = formatDuration(step.durationMs);
  const meta = [
    typeof step.exitCode === "number" ? `kode keluar ${step.exitCode}` : null,
    duration,
  ].filter(Boolean) as string[];
  return (
    <li className="chat-activity-step">
      <div className="chat-activity-row">
        <StatusIcon status={step.status} />
        <span className="chat-activity-name">{labelFor(step.toolName)}</span>
        <span className="chat-activity-status">{statusLabel(step.status)}</span>
      </div>
      {step.detail && <code className="chat-activity-command">{step.detail}</code>}
      {meta.length > 0 && <span className="chat-activity-meta">{meta.join(" · ")}</span>}
      {detail && (
        <>
          <button
            type="button"
            className="chat-activity-detail-toggle"
            aria-expanded={open}
            onClick={() => setOpen((current) => !current)}
          >
            {open ? "Sembunyikan hasil" : "Lihat hasil"}
          </button>
          {open && <pre className="chat-activity-output">{detail}</pre>}
        </>
      )}
    </li>
  );
}

export default function ChatActivity({
  run,
  onStop,
  onResume,
  actionBusy = false,
}: {
  run: CodingRun;
  onStop?: () => void;
  onResume?: () => void;
  actionBusy?: boolean;
}) {
  const active = ["queued", "running", "retrying"].includes(run.status);
  const steps = stepsFromRun(run);
  const [expanded, setExpanded] = useState(active);

  useEffect(() => {
    if (active) setExpanded(true);
  }, [active]);

  const runningStep = steps.find((step) => step.status === "running");
  const failed = steps.filter((step) => step.status === "failed").length;
  const waitingApproval = run.status === "waiting" || steps.some((step) => step.status === "approval_required");
  const summary = run.status === "queued"
    ? "Menunggu worker"
    : run.status === "retrying"
      ? "Koneksi model terganggu. Menunggu percobaan berikutnya"
      : run.status === "running"
        ? runningStep
          ? `${labelFor(runningStep.toolName)}${runningStep.detail ? `: ${runningStep.detail}` : ""}`
          : "Agent sedang bekerja"
        : run.status === "waiting_input"
          ? "Agent membutuhkan jawaban"
          : run.status === "paused"
            ? "Pekerjaan dijeda karena tidak ada progres"
            : run.status === "failed"
              ? `Pekerjaan berhenti${failed ? ` · ${failed} langkah gagal` : ""}`
              : run.status === "cancelled"
                ? "Pekerjaan dihentikan"
                : waitingApproval
                  ? `${steps.length} langkah · menunggu persetujuan`
                  : `${steps.length} langkah selesai`;

  return (
    <section className="chat-activity" aria-label="Aktivitas coding agent">
      <button
        type="button"
        className="chat-activity-toggle"
        aria-expanded={expanded}
        onClick={() => setExpanded((current) => !current)}
      >
        <ChevronDown
          size={15}
          aria-hidden="true"
          className={`chat-activity-chevron${expanded ? " is-open" : ""}`}
        />
        <Terminal size={14} aria-hidden="true" />
        <span className="chat-activity-summary">{summary}</span>
        <span className="chat-activity-live">
          {statusLabel(run.status === "completed" ? "done" : run.status)}
        </span>
      </button>
      {expanded && (
        <>
          {steps.length > 0 ? (
            <ol className="chat-activity-list">
              {steps.map((step, index) => (
                <StepRow key={step.toolCallId ?? `${step.toolName}-${index}`} step={step} />
              ))}
            </ol>
          ) : (
            <p className="chat-activity-empty">
              {active ? "Progres akan muncul setelah worker memulai langkah pertama." : "Tidak ada langkah tercatat."}
            </p>
          )}
          {run.error && (
            <p className="chat-activity-run-error" role="alert">
              {run.error}
            </p>
          )}
          {(onStop || (run.canResume && onResume)) && (
            <div className="chat-activity-actions">
              {onStop && active && (
                <button type="button" className="danger" disabled={actionBusy} onClick={onStop}>
                  Hentikan pekerjaan
                </button>
              )}
              {run.canResume && onResume && (
                <button type="button" disabled={actionBusy} onClick={onResume}>
                  Lanjutkan pekerjaan
                </button>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
