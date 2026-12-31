import { CalendarDays, FileText, FolderGit2, History, Pencil, RotateCcw, ScrollText, Shuffle } from "lucide-react";
import { type ReactNode, useLayoutEffect, useMemo, useRef, useState } from "react";
import { type Artifact as ArtifactData } from "../ChatArtifacts";
import { groupTranscript } from "../chatTranscript";
import { ApprovalDiff, type LiveEvent } from "../CodingLive";
import { Confirmation, Terminal } from "./activity";
import { Attachment } from "./composer";
import ClarificationCard from "./ClarificationCard";
import { parseUserMessage, replaceUserText } from "./message-text";
import { Artifact } from "./outputs";
import { CopyButton, Markdown, Trace } from "./primitives";
import { RunActivity, RunResults } from "./run";
import { ACTIVE_STATUSES, type Approval, buildRunView, type CodingRun, linkResumedRuns } from "./run-view";
import { Checkpoint, Marker, MessageBranch } from "./thread";

export type ChatMessage = {
  id: string;
  role: string;
  content: string;
  createdAt?: string;
  mode?: "plan" | "agent" | null;
  references?: ArtifactData[];
  artifacts?: ArtifactData[];
  versions?: { ids: string[]; index: number };
};

export type ThreadAgent = {
  name: string;
  initials: string;
  tone: number;
  /** Provider label shown beside the agent name. */
  modelNote: string;
};

export type ThreadProps = {
  orgId: string;
  agent: ThreadAgent;
  messages: ChatMessage[];
  runs: CodingRun[];
  approvals: Approval[];
  live: LiveEvent[];
  skillNames: string[];
  /** Answer text still streaming, if any. */
  draft: string;
  sending: boolean;
  /** A turn is in progress, so versions and checkpoints are locked. */
  busy: boolean;
  decidingId: string | null;
  runActionId: string | null;
  /** Messages kept after a restored checkpoint. */
  continuation: { count: number; messageId: string } | null;
  onDecide: (approval: Approval, decision: "approved" | "rejected") => void;
  onResume: (run: CodingRun) => void;
  onAnswerClarification: (run: CodingRun, answer: string) => void;
  onSkipClarification: (run: CodingRun) => void;
  onStopCommand: (approvalId: string) => void;
  onOpenArtifact: (artifact: ArtifactData) => void;
  onRetry: (messageId: string) => void;
  onEdit: (messageId: string, content: string, mode: "plan" | "agent") => void;
  onRestore: (messageId: string) => void;
  onSelectVersion: (messageId: string) => void;
  /** Replaces artifact loading, for the component gallery. */
  loadArtifact?: (artifact: ArtifactData) => Promise<string>;
};

const modeName = (mode: "plan" | "agent") => (mode === "agent" ? "Agent" : "Plan");

function dayLabel(date: Date) {
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (date.toDateString() === today.toDateString()) return "Hari ini";
  if (date.toDateString() === yesterday.toDateString()) return "Kemarin";
  return date.toLocaleDateString("id-ID", { day: "numeric", month: "long", year: "numeric" });
}

function UserMessage({
  message,
  props,
}: {
  message: ChatMessage;
  props: ThreadProps;
}) {
  const parsed = parseUserMessage(message.content, props.skillNames);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(parsed.text);
  const attached = parsed.skill || parsed.attachments.length > 0 || (message.references?.length ?? 0) > 0;
  return (
    <div className="msg-row user">
      {attached && (
        <ul className="ai-attachments is-sent" aria-label="Skill dan lampiran pesan ini">
          {parsed.skill && <Attachment icon={<ScrollText size={16} />} name={parsed.skill} meta="Skill" />}
          {parsed.attachments.map((name, index) =>
            name.startsWith("github:") ? (
              <Attachment key={`${name}-${index}`} icon={<FolderGit2 size={16} />} name={name.slice(7)} meta="Repositori GitHub" />
            ) : (
              <Attachment key={`${name}-${index}`} icon={<FileText size={16} />} name={name} meta="Lampiran" />
            ),
          )}
          {message.references?.map((artifact) => (
            <Attachment
              key={artifact.revisionId}
              icon={<FileText size={16} />}
              name={artifact.name}
              meta={`Versi ${artifact.version}`}
              onOpen={() => props.onOpenArtifact(artifact)}
            />
          ))}
        </ul>
      )}
      {editing ? (
        <form
          className="ai-edit"
          onSubmit={(event) => {
            event.preventDefault();
            setEditing(false);
            props.onEdit(message.id, replaceUserText(message.content, text, props.skillNames), message.mode ?? "plan");
          }}
        >
          <textarea
            value={text}
            autoFocus
            rows={3}
            aria-label="Ubah pesan"
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") setEditing(false);
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }
            }}
          />
          <p className="ai-note">Pesan lama tetap tersimpan sebagai versi sebelumnya.</p>
          <div className="ai-actions">
            <button type="button" className="ghost" onClick={() => setEditing(false)}>
              Batal
            </button>
            <button type="submit" disabled={props.busy || !text.trim()}>
              Kirim
            </button>
          </div>
        </form>
      ) : (
        parsed.text && <div className="msg user">{parsed.text}</div>
      )}
      {!editing && (
        <div className="ai-user-actions">
          {message.versions && (
            <MessageBranch {...message.versions} disabled={props.busy} onSelect={props.onSelectVersion} />
          )}
          <CopyButton text={parsed.text} label="Salin pesan" />
          {parsed.text && (
            <button
              type="button"
              className="ai-icon-button"
              aria-label="Ubah pesan"
              title="Ubah pesan"
              disabled={props.busy}
              onClick={() => {
                setText(parsed.text);
                setEditing(true);
              }}
            >
              <Pencil size={14} aria-hidden="true" />
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export default function ChatThread(props: ThreadProps) {
  const { agent, messages, runs, approvals, live, busy } = props;
  const transcript = useMemo(() => groupTranscript(messages, linkResumedRuns(runs, live, messages), approvals),
    [messages, runs, approvals, live]);
  const [history, setHistory] = useState({ firstKey: "", count: 20 });
  const firstKey = transcript.turns[0]?.key ?? "";
  const visibleCount = history.firstKey === firstKey ? history.count : 20;
  // Keep unanswered questions and approvals reachable even in older turns.
  const actionableIndex = transcript.turns.findIndex(turn =>
    turn.runs.some(run => ACTIVE_STATUSES.includes(run.status) || run.status === "waiting" || run.status === "waiting_input") ||
    turn.approvals.some(approval => approval.status === "pending" || approval.status === "approved"));
  const hiddenCount = Math.min(Math.max(0, transcript.turns.length - visibleCount),
    actionableIndex < 0 ? transcript.turns.length : actionableIndex);
  const visibleTurns = transcript.turns.slice(hiddenCount);
  const views = useMemo(() => {
    const result = new Map<string, ReturnType<typeof buildRunView>>();
    const eventsByRun = new Map<string, LiveEvent[]>();
    for (const event of live) {
      if (!event.runId) continue;
      const events = eventsByRun.get(event.runId) ?? [];
      events.push(event);
      eventsByRun.set(event.runId, events);
    }
    for (const run of [...transcript.turns.slice(hiddenCount).flatMap(turn => turn.runs), ...transcript.trailingRuns]) {
      const executing = approvals.some(approval => approval.runId === run.id &&
        (approval.status === "approved" || approval.id === props.decidingId));
      result.set(run.id, buildRunView(executing ? { ...run, status: "running" } : run, eventsByRun.get(run.id) ?? [], approvals));
    }
    return result;
  }, [transcript, hiddenCount, live, approvals, props.decidingId]);
  const historyButton = useRef<HTMLButtonElement>(null);
  const scrollRestore = useRef<{ viewport: HTMLElement; height: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const saved = scrollRestore.current;
    if (!saved) return;
    saved.viewport.scrollTop = saved.top + saved.viewport.scrollHeight - saved.height;
    scrollRestore.current = null;
  }, [visibleCount]);
  const lastKey = transcript.turns.at(-1)?.key;

  const confirmation = (approval: Approval, showDiff: boolean) => (
    <Confirmation
      key={approval.id}
      approval={approval}
      busy={Boolean(props.decidingId) || runs.some((run) => run.id === approval.runId && run.status === "running")}
      onDecide={(decision) => props.onDecide(approval, decision)}
    >
      {approval.toolName === "apply_patch" && showDiff && (
        <ApprovalDiff id={approval.id} status={approval.status} version={approval.baseVersion} />
      )}
    </Confirmation>
  );

  function runParts(run: CodingRun, turnApprovals: Approval[]) {
    const own = turnApprovals.filter((approval) => approval.runId === run.id);
    // A command approved a moment ago is running even though the stored run still says waiting.
    const executing = own.find((item) => item.status === "approved" || item.id === props.decidingId);
    const view = views.get(run.id)!;
    const command = executing?.toolName === "command_run" ? executing.id : null;
    const clarification = view.clarificationEvent?.clarification;
    const pendingClarification = run.status === "waiting_input" && clarification?.status === "pending";
    const skippedClarification = run.status === "cancelled" && clarification?.status === "skipped";
    return {
      waitingForModel: run.status === "running" && !view.items.length && !view.plan && !view.todos?.length && !own.length,
      activity: (
        <>
          <RunActivity
            run={run}
            view={view}
            busy={props.runActionId === run.id}
            onResume={() => props.onResume(run)}
            onStopCommand={command ? () => props.onStopCommand(command) : undefined}
          />
          {(pendingClarification || skippedClarification) && clarification && (
            <ClarificationCard
              question={clarification.question}
              options={clarification.options}
              allowCustom={clarification.allowCustom}
              status={clarification.status}
              disabled={props.runActionId === run.id}
              onSubmit={(answer) => props.onAnswerClarification(run, answer)}
              onSkip={() => props.onSkipClarification(run)}
            />
          )}
        </>
      ),
      hideAssistantText: Boolean(pendingClarification || skippedClarification),
      approvals: own.map((approval) => confirmation(approval, approval.status === "pending" || !view.changes.length)),
      results: <RunResults run={run} view={view} agentName={agent.name} />,
    };
  }

  let previousDay = "";
  let previousMode: "plan" | "agent" | null = null;
  return (
    <>
      {hiddenCount > 0 && (
        <button ref={historyButton} type="button" className="ghost small" onClick={() => {
          const viewport = historyButton.current?.closest<HTMLElement>(".messages");
          if (viewport) scrollRestore.current = { viewport, height: viewport.scrollHeight, top: viewport.scrollTop };
          setHistory({ firstKey, count: visibleCount + 20 });
        }}>Tampilkan pesan sebelumnya ({hiddenCount} giliran)</button>
      )}
      {visibleTurns.map((turn) => {
        const isLast = turn.key === lastKey;
        const user = turn.messages.filter((message) => message.role === "user");
        const replies = turn.messages.filter((message) => message.role !== "user");
        const markers: ReactNode[] = [];
        const first = turn.messages[0];
        if (first?.createdAt) {
          const day = dayLabel(new Date(first.createdAt));
          if (day !== previousDay) {
            markers.push(<Marker key="day" separator icon={<CalendarDays size={12} />}>{day}</Marker>);
            previousDay = day;
          }
        }
        const mode = user[0]?.mode;
        if (mode) {
          if (previousMode && previousMode !== mode) {
            markers.push(<Marker key="mode" icon={<Shuffle size={12} />}>Beralih ke mode {modeName(mode)}</Marker>);
          }
          previousMode = mode;
        }
        const linked = new Set(replies.map((message) => message.id));
        const openRuns = turn.runs.filter((run) => !run.assistantMessageId || !linked.has(run.assistantMessageId));
        const needsReview = turn.runs.some(run => run.patchReviewRequired && ["paused", "failed"].includes(run.status));
        const runIds = new Set(turn.runs.map((run) => run.id));
        const looseApprovals = turn.approvals.filter((approval) => !approval.runId || !runIds.has(approval.runId));
        const draft = isLast && props.draft;
        const waiting = isLast && props.sending && !draft && !openRuns.length;
        const hasAssistant = replies.length > 0 || openRuns.length > 0 || looseApprovals.length > 0 || draft || waiting;
        const lastReply = replies.at(-1);
        return (
          <div key={turn.key} className="chat-turn" data-turn>
            {markers}
            {user.map((message) => (
              <UserMessage key={message.id} message={message} props={props} />
            ))}
            {hasAssistant && (
              <div className="msg-row assistant">
                <span className={`msg-avatar tone-${agent.tone}`} aria-hidden="true">
                  {agent.initials}
                </span>
                <div className="msg-col">
                  <div className="msg-head">
                    <strong>{agent.name}</strong>
                    {(replies[0]?.mode ?? mode) && <span className="message-mode">{modeName((replies[0]?.mode ?? mode)!)}</span>}
                    <span className="model-tag">{agent.modelNote}</span>
                  </div>
                  {replies.map((message) => {
                    const parts = turn.runs
                      .filter((run) => run.assistantMessageId === message.id)
                      .map((run) => ({ id: run.id, ...runParts(run, turn.approvals) }));
                    return (
                      <div key={message.id} className="ai-reply">
                        {parts.map((part) => (
                          <div key={part.id} className="ai-run">
                            {part.activity}
                            {part.approvals}
                          </div>
                        ))}
                        {!parts.some((part) => part.hideAssistantText) && (
                          <div className="msg assistant">
                            <Markdown text={message.content} />
                          </div>
                        )}
                        {parts.map((part) => (
                          <div key={part.id} className="ai-run">{part.results}</div>
                        ))}
                        {message.artifacts?.map((artifact) => (
                          <Artifact
                            key={artifact.revisionId}
                            artifact={artifact}
                            orgId={props.orgId}
                            onOpen={props.onOpenArtifact}
                            loadContent={props.loadArtifact && (() => props.loadArtifact!(artifact))}
                          />
                        ))}
                        <div className="ai-message-actions">
                          {message.versions && (
                            <MessageBranch {...message.versions} disabled={busy} onSelect={props.onSelectVersion} />
                          )}
                          <CopyButton text={message.content} label={`Salin jawaban ${agent.name}`} />
                          <button
                            type="button"
                            className="ai-icon-button"
                            disabled={busy || needsReview}
                            aria-label="Coba lagi jawaban"
                            title="Coba lagi jawaban"
                            onClick={() => props.onRetry(message.id)}
                          >
                            <RotateCcw size={14} aria-hidden="true" />
                          </button>
                          {message === lastReply && <span className="msg-token">token dari kunci API kamu</span>}
                        </div>
                      </div>
                    );
                  })}
                  {openRuns.map((run) => {
                    const parts = runParts(run, turn.approvals);
                    return (
                      <div key={run.id} className="ai-run">
                        {parts.waitingForModel && !draft && <Trace title="Menunggu model…" shimmer />}
                        {parts.activity}
                        {parts.approvals}
                        {parts.results}
                      </div>
                    );
                  })}
                  {looseApprovals.map((approval) => confirmation(approval, true))}
                  {draft && (
                    <div className="msg assistant">
                      <Markdown text={draft} />
                    </div>
                  )}
                  {waiting && <Trace title="Menunggu model…" shimmer />}
                </div>
              </div>
            )}
            {!replies.length && !busy && !needsReview && isLast && user[0] && (
              <div className="ai-message-actions">
                <button type="button" className="ai-text-button" onClick={() => props.onRetry(user[0]!.id)}>
                  <RotateCcw size={14} aria-hidden="true" /> Coba lagi
                </button>
              </div>
            )}
            {!isLast && lastReply && (
              <Checkpoint
                label={lastReply.content.slice(0, 60)}
                disabled={busy}
                onRestore={() => props.onRestore(lastReply.id)}
              />
            )}
          </div>
        );
      })}
      {transcript.trailingRuns.map((run) => {
        const parts = runParts(run, approvals);
        return <div key={run.id} className="ai-run">{parts.activity}{parts.approvals}{parts.results}</div>;
      })}
      {transcript.trailingApprovals.map((approval) => confirmation(approval, true))}
      {props.continuation && (
        <Marker separator icon={<History size={12} />}>
          Percakapan dipulihkan ke titik ini.
          <button
            type="button"
            className="ai-text-button"
            disabled={busy}
            onClick={() => props.onSelectVersion(props.continuation!.messageId)}
          >
            Lihat lanjutan yang tersimpan
          </button>
        </Marker>
      )}
      {live.some((event) => !event.runId && event.kind.startsWith("log.")) && (
        <Terminal
          title="Log preview"
          output={live
            .filter((event) => !event.runId && event.kind.startsWith("log."))
            .map((event) => event.payload.text ?? "")
            .join("")}
        />
      )}
    </>
  );
}
