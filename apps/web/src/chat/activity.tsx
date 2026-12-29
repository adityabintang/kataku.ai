/** What the agent did: reasoning, tools, commands, subagents and approvals. */
import { Bot, Brain, ListChecks, ShieldQuestion, Square, SquareTerminal, TriangleAlert, Wrench } from "lucide-react";
import type { Subagent as SubagentData } from "@kataku/shared-types";
import { type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import {
  Card,
  CodeBlock,
  CopyButton,
  cx,
  formatDuration,
  Markdown,
  StatusIcon,
  statusText,
  toolLabel,
  Trace,
  useAutoOpen,
} from "./primitives";
import { type Approval, parseStack, type ReasoningView, type StepView, type ViewStatus } from "./run-view";

export function Reasoning({ block }: { block: ReasoningView }) {
  const [open, toggle] = useAutoOpen(block.streaming);
  const duration = formatDuration(block.durationMs);
  return (
    <Trace
      className="ai-reasoning"
      icon={<Brain size={14} aria-hidden="true" />}
      title={block.streaming ? "Sedang berpikir" : duration ? `Berpikir selama ${duration}` : "Penalaran model"}
      shimmer={block.streaming}
      open={open}
      onToggle={toggle}
    >
      <Markdown text={block.text} />
    </Trace>
  );
}

export function Terminal({
  command,
  output,
  exitCode,
  running = false,
  onStop,
  title = "Terminal",
}: {
  command?: string;
  output?: string;
  exitCode?: number;
  running?: boolean;
  onStop?: () => void;
  title?: string;
}) {
  const ref = useRef<HTMLPreElement>(null);
  const follow = useRef(true);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (element && follow.current) element.scrollTop = element.scrollHeight;
  }, [output, expanded]);
  const transcript = [command ? `$ ${command}` : "", output ?? ""].filter(Boolean).join("\n");
  const long = transcript.split("\n").length > 10;
  return (
    <figure className="ai-terminal">
      <figcaption>
        <SquareTerminal size={14} aria-hidden="true" />
        <span>{title}</span>
        {typeof exitCode === "number" && (
          <span className={cx("ai-exit", exitCode !== 0 && "is-failed")}>kode keluar {exitCode}</span>
        )}
        {running && <span className="ai-shimmer">berjalan</span>}
        <span className="ai-spacer" />
        {long && (
          <button type="button" className="ai-text-button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            {expanded ? "Ringkas" : "Perluas"}
          </button>
        )}
        {running && onStop && (
          <button type="button" className="ai-text-button" onClick={onStop}>
            <Square size={12} aria-hidden="true" /> Hentikan
          </button>
        )}
        {transcript && <CopyButton text={transcript} label="Salin terminal" />}
      </figcaption>
      <pre
        ref={ref}
        tabIndex={0}
        aria-label={title}
        className={cx(expanded && "is-expanded")}
        onScroll={(event) => {
          const element = event.currentTarget;
          follow.current = element.scrollHeight - element.scrollTop - element.clientHeight < 24;
        }}
      >
        {command && <span className="ai-terminal-command">$ {command}{"\n"}</span>}
        {output || (running ? "Menunggu keluaran…" : "Tidak ada keluaran.")}
      </pre>
    </figure>
  );
}

export function StackTrace({ stack, message, defaultOpen = false }: { stack: string; message?: string; defaultOpen?: boolean }) {
  const parsed = parseStack(stack);
  if (!parsed) return <CodeBlock code={stack} label="Galat" />;
  return (
    <div className="ai-stack">
      <Trace
        icon={<TriangleAlert size={14} aria-hidden="true" />}
        title={message ?? parsed.message}
        meta={`${parsed.frames.length} frame`}
        defaultOpen={defaultOpen}
      >
        <ol className="ai-frames">
          {parsed.frames.map((frame, index) => (
            <li key={index} className={cx(frame.internal && "is-internal")}>
              <span>{frame.fn ?? "(anonim)"}</span>
              <code>
                {frame.file}:{frame.line}
                {frame.column !== undefined && `:${frame.column}`}
              </code>
              {frame.internal && <span className="visually-hidden">(pustaka)</span>}
            </li>
          ))}
        </ol>
      </Trace>
      <CopyButton text={stack} label="Salin stack trace" />
    </div>
  );
}

const terminalTools = (name: string) => name.startsWith("git_") || name === "run_shell_command";

function toolDetail(step: StepView): string | undefined {
  if (step.detail && step.detail !== step.toolName) {
    // Server summaries of file tools start with the tool id, which the label already says.
    return step.detail.startsWith(`${step.toolName} `) ? step.detail.slice(step.toolName.length + 1) : step.detail;
  }
  const value = step.args?.query ?? step.args?.url ?? step.args?.name ?? step.args?.agent;
  return typeof value === "string" ? value : undefined;
}

export function Tool({ step }: { step: StepView }) {
  const detail = toolDetail(step);
  const running = step.status === "running";
  const duration = formatDuration(step.durationMs);
  const stackInOutput = !step.stack && step.status === "failed" && step.output && parseStack(step.output);
  const content: ReactNode[] = [];
  if (step.args) {
    content.push(<CodeBlock key="args" label="Masukan" code={JSON.stringify(step.args, null, 2)} />);
  }
  if (step.output && terminalTools(step.toolName)) {
    content.push(<Terminal key="terminal" command={step.detail} output={step.output} exitCode={step.exitCode} />);
  } else if (step.output && step.toolName !== "apply_patch" && !stackInOutput) {
    content.push(<CodeBlock key="output" label="Keluaran" code={step.output} />);
  }
  if (stackInOutput) content.push(<StackTrace key="output-stack" stack={step.output!} />);
  if (step.error && step.error !== step.output) {
    content.push(<p key="error" className="ai-error-text">{step.error}</p>);
  }
  if (step.stack) content.push(<StackTrace key="stack" stack={step.stack} />);
  return (
    <Trace
      className={`ai-tool is-${step.status}`}
      icon={<StatusIcon status={step.status} />}
      title={
        <>
          {toolLabel(step.toolName)}
          {detail && <code className="ai-tool-detail">{detail}</code>}
        </>
      }
      meta={[statusText[step.status], duration].filter(Boolean).join(" · ")}
      shimmer={running}
    >
      {!running && content.length ? content : null}
    </Trace>
  );
}

export function SandboxRun({ step, onStop }: { step: StepView; onStop?: () => void }) {
  const tabs = ["Konsol", "Perintah"] as const;
  const [tab, setTab] = useState<(typeof tabs)[number]>("Konsol");
  const id = useId();
  const command = typeof step.args?.command === "string" ? step.args.command : (step.detail ?? "");
  const cwd = typeof step.args?.cwd === "string" ? step.args.cwd : ".";
  const running = step.status === "running";
  const output = step.log ?? step.output;
  function move(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const next = tabs[(tabs.indexOf(tab) + 1) % tabs.length]!;
    setTab(next);
    document.getElementById(`${id}-${next}`)?.focus();
  }
  return (
    <Card
      className="ai-sandbox"
      label="Eksekusi di sandbox"
      icon={<StatusIcon status={step.status} />}
      title="Eksekusi di sandbox"
      description={[statusText[step.status], formatDuration(step.durationMs)].filter(Boolean).join(" · ")}
      actions={
        running && onStop && (
          <button type="button" className="ai-text-button" onClick={onStop}>
            <Square size={12} aria-hidden="true" /> Hentikan
          </button>
        )
      }
    >
      <div className="ai-tabs" role="tablist" aria-label="Tampilan eksekusi" onKeyDown={move}>
        {tabs.map((name) => (
          <button
            key={name}
            id={`${id}-${name}`}
            type="button"
            role="tab"
            aria-selected={tab === name}
            aria-controls={`${id}-panel`}
            tabIndex={tab === name ? 0 : -1}
            onClick={() => setTab(name)}
          >
            {name}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${tab}`}>
        {tab === "Konsol" ? (
          <Terminal title="Konsol" output={output} exitCode={step.exitCode} running={running} />
        ) : (
          <CodeBlock code={command} label={`Folder kerja: ${cwd}`} />
        )}
      </div>
      {step.error && <p className="ai-error-text">{step.error}</p>}
      {step.stack && <StackTrace stack={step.stack} />}
    </Card>
  );
}

export function Task({ title, steps, running, children }: { title: string; steps: number; running: boolean; children: ReactNode }) {
  const [open, toggle] = useAutoOpen(running);
  return (
    <Trace
      className="ai-task"
      icon={<ListChecks size={14} aria-hidden="true" />}
      title={title}
      meta={`${steps} langkah`}
      open={open}
      onToggle={toggle}
      shimmer={running}
    >
      {children}
    </Trace>
  );
}

/** The ordered record of a run. Consecutive steps under the same to-do item form a Task. */
export function ChainOfThought({
  items,
  active,
  failed,
  onStopCommand,
}: {
  items: (StepView | ReasoningView)[];
  active: boolean;
  failed: boolean;
  onStopCommand?: () => void;
}) {
  const [open, toggle] = useAutoOpen(active);
  const steps = items.filter((item): item is StepView => item.kind === "tool");
  const failures = steps.filter((step) => step.status === "failed").length;
  const groups: { task?: string; items: (StepView | ReasoningView)[] }[] = [];
  for (const item of items) {
    const task = item.kind === "tool" ? item.task : undefined;
    const last = groups.at(-1);
    if (last && last.task === task) last.items.push(item);
    else groups.push({ task, items: [item] });
  }
  const render = (item: StepView | ReasoningView) =>
    item.kind === "reasoning" ? <Reasoning key={item.id} block={item} />
      : item.toolName === "command_run" ? <SandboxRun key={item.id} step={item} onStop={onStopCommand} />
        : <Tool key={item.id} step={item} />;
  const current = steps.find((step) => step.status === "running");
  return (
    <Trace
      className="ai-chain"
      icon={<Wrench size={14} aria-hidden="true" />}
      title={
        active
          ? current ? `${toolLabel(current.toolName)}…` : "Agent sedang bekerja"
          : `${steps.length} langkah kerja${failures ? `, ${failures} gagal` : ""}`
      }
      meta={active ? `${steps.length} langkah` : failed ? "berhenti" : "lihat urutan"}
      shimmer={active}
      open={open}
      onToggle={toggle}
    >
      {groups.map((group, index) =>
        group.task ? (
          <Task
            key={`${group.task}-${index}`}
            title={group.task}
            steps={group.items.length}
            running={active && group.items.some((item) => item.kind === "tool" && item.status === "running")}
          >
            {group.items.map(render)}
          </Task>
        ) : (
          group.items.map(render)
        ),
      )}
    </Trace>
  );
}

const subagentStatus: Record<SubagentData["status"], ViewStatus> = { running: "running", done: "done", failed: "failed" };

export function Subagent({ data, active }: { data: SubagentData; active: boolean }) {
  // A run that ended cannot still have a working subagent.
  const status: ViewStatus = data.status === "running" && !active ? "stopped" : subagentStatus[data.status];
  const running = status === "running";
  const [open, toggle] = useAutoOpen(running);
  return (
    <section className="ai-card ai-subagent" aria-label={`Subagent ${data.name}`}>
      <Trace
        icon={running || status === "done" ? <Bot size={14} aria-hidden="true" /> : <StatusIcon status={status} />}
        title={running ? `${data.name} sedang bekerja` : `${data.name} · ${statusText[status]}`}
        meta={[`${data.steps.length} langkah`, formatDuration(data.durationMs)].filter(Boolean).join(" · ")}
        shimmer={running}
        open={open}
        onToggle={toggle}
      >
        <p className="ai-subagent-task">
          {data.model && <span className="ai-badge">{data.model}</span>}
          <span>{data.task}</span>
        </p>
        {data.steps.map((step) => (
          <Trace
            key={step.toolCallId}
            icon={<StatusIcon status={step.status === "running" && !active ? "stopped" : step.status} />}
            title={toolLabel(step.toolName)}
            meta={[statusText[step.status], formatDuration(step.durationMs)].filter(Boolean).join(" · ")}
          >
            {step.output ? <CodeBlock label="Keluaran" code={step.output} /> : null}
          </Trace>
        ))}
        {data.result && <Markdown text={data.result} />}
        {data.error && <p className="ai-error-text">{data.error}</p>}
      </Trace>
    </section>
  );
}

const approvalTitle: Record<string, string> = {
  pending: "Setujui operasi ini?",
  approved: "Disetujui, sedang dijalankan",
  executed: "Disetujui dan sudah dijalankan",
  rejected: "Ditolak, tidak dijalankan",
  expired: "Persetujuan kedaluwarsa, tidak dijalankan",
  failed: "Disetujui, tetapi gagal dijalankan",
};

export function Confirmation({
  approval,
  busy,
  onDecide,
  children,
}: {
  approval: Approval;
  busy: boolean;
  onDecide: (decision: "approved" | "rejected") => void;
  children?: ReactNode;
}) {
  const coding = approval.kind === "coding";
  const pending = approval.status === "pending";
  const title = approvalTitle[approval.status] ?? approval.status;
  const command = approval.command || approval.toolName || "Operasi coding";
  const until = approval.expiresAt
    ? new Date(approval.expiresAt).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" })
    : null;
  return (
    <Card
      className={`ai-confirmation is-${approval.status}`}
      label={coding ? "Persetujuan coding agent" : "Persetujuan perintah shell"}
      icon={<ShieldQuestion size={14} />}
      title={title}
      description={
        <>
          {coding ? toolLabel(approval.toolName ?? undefined) : "Perintah shell"}
          {approval.cwd && ` · folder ${approval.cwd}`}
          {pending && until && ` · berlaku sampai ${until}`}
        </>
      }
    >
      {/* The stored result of an approved command already starts with the command line. */}
      {approval.status === "executed" && !coding ? (
        <Terminal command={approval.result?.startsWith("$ ") ? undefined : command} output={approval.result ?? undefined} />
      ) : (
        <code className="ai-command">{command}</code>
      )}
      {children}
      {approval.status === "executed" && coding && approval.toolName !== "apply_patch" && approval.result && (
        <Terminal command={command} output={approval.result} />
      )}
      {approval.error && (
        <p className="ai-error-text" role="alert">
          {approval.error}
        </p>
      )}
      {pending && (
        <div className="ai-actions">
          <button type="button" className="ghost" disabled={busy} onClick={() => onDecide("rejected")}>
            Tolak
          </button>
          <button type="button" disabled={busy} onClick={() => onDecide("approved")}>
            Setujui dan jalankan
          </button>
        </div>
      )}
    </Card>
  );
}
