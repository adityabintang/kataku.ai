/** One agent run, split into what happened before the answer and what it produced. */
import { Clock, Pause, Share2, Square, TriangleAlert, WifiOff } from "lucide-react";
import { useState } from "react";
import { ChainOfThought, Reasoning, StackTrace, Subagent } from "./activity";
import { Plan, Queue, Sources } from "./agent-state";
import { Canvas, Commit, FileTree } from "./outputs";
import { Card, toolLabel } from "./primitives";
import { buildGraph, type CodingRun, type ReasoningView, type RunView } from "./run-view";
import { Marker } from "./thread";
import { BrowserActivityList, BrowserScreenshots } from "./browser";

function RunState({
  run,
  onResume,
  busy,
}: {
  run: CodingRun;
  onResume?: () => void;
  busy: boolean;
}) {
  const retryAt = run.retryAt ? new Date(run.retryAt) : null;
  const state: Record<string, [typeof Clock, string]> = {
    queued: [Clock, "Menunggu giliran dikerjakan"],
    retrying: [
      WifiOff,
      `Koneksi model terganggu. Akan dicoba lagi${retryAt ? ` pukul ${retryAt.toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" })}` : ""}.`,
    ],
    paused: [Pause, "Dijeda karena tidak ada progres"],
    waiting: [Clock, "Menunggu persetujuanmu"],
    waiting_input: [Clock, "Menunggu jawabanmu"],
    cancelled: [Square, "Dihentikan"],
  };
  if (run.patchReviewRequired && ["paused", "failed"].includes(run.status))
    return (
      <Marker icon={<TriangleAlert size={14} />}>
        Hasil apply_patch belum bisa dipastikan. Periksa perubahan file dan riwayat persetujuan
        di workspace. Setelah memastikan isi file, kirim instruksi baru hanya untuk perubahan
        yang masih diperlukan.
      </Marker>
    );
  const entry = state[run.status];
  const resume = run.status !== "waiting_input" && run.canResume && onResume;
  if (!entry && !resume) return null;
  const [Icon, text] = entry ?? [Pause, "Pekerjaan berhenti sebelum selesai"];
  return (
    <Marker icon={<Icon size={14} />}>
      {text}
      {resume && (
        <button type="button" className="ai-text-button" disabled={busy} onClick={onResume}>
          Lanjutkan pekerjaan
        </button>
      )}
    </Marker>
  );
}

export function RunActivity({
  run,
  view,
  busy,
  onResume,
  onStopCommand,
}: {
  run: CodingRun;
  view: RunView;
  busy: boolean;
  onResume?: () => void;
  onStopCommand?: () => void;
}) {
  const reasoning = view.items.filter((item): item is ReasoningView => item.kind === "reasoning");
  return (
    <>
      <RunState run={run} onResume={onResume} busy={busy} />
      <BrowserActivityList activities={view.browserActivities} />
      {view.plan && <Plan plan={view.plan} active={view.active} />}
      {view.todos && <Queue todos={view.todos} active={view.active} />}
      {view.steps.length > 0 ? (
        <ChainOfThought
          items={view.items}
          active={view.active}
          failed={run.status === "failed"}
          onStopCommand={onStopCommand}
        />
      ) : (
        reasoning.map((block) => <Reasoning key={block.id} block={block} />)
      )}
      {Object.entries(view.subagents).map(([id, data]) => (
        <Subagent key={id} data={data} active={view.active} />
      ))}
      {view.failure && (
        <Card
          className="ai-failure"
          label="Pekerjaan gagal"
          icon={<TriangleAlert size={16} />}
          title="Pekerjaan berhenti karena galat"
        >
          <p className="ai-error-text" role="alert">{view.failure.message}</p>
          {view.failure.stack && <StackTrace stack={view.failure.stack} />}
        </Card>
      )}
    </>
  );
}

export function RunResults({ run, view, agentName }: { run: CodingRun; view: RunView; agentName: string }) {
  const [canvas, setCanvas] = useState(false);
  const commits = view.steps.filter((step) => step.commit);
  return (
    <>
      {view.changes.length > 0 && <FileTree changes={view.changes} />}
      {commits.map((step) => (
        <Commit key={step.id} commit={step.commit!} />
      ))}
      <Sources sources={view.sources} />
      {(view.browserActivities?.some((item) => item.activity.screenshotId) ||
        run.events?.some((item) => item.toolName === "computer_use" && item.args?.action === "screenshot")) && (
        <BrowserScreenshots runId={run.id} revision={view.browserActivities?.length ?? 0} active={view.active} />
      )}
      {view.steps.length > 0 && (
        <>
          <button type="button" className="ai-text-button ai-canvas-toggle" aria-expanded={canvas} onClick={() => setCanvas(!canvas)}>
            <Share2 size={14} aria-hidden="true" />
            {canvas ? "Tutup canvas" : "Lihat canvas"}
          </button>
          {canvas && <Canvas graph={buildGraph(view, run.status, agentName, toolLabel)} />}
        </>
      )}
    </>
  );
}
