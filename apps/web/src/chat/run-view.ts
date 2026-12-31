/**
 * Pure view data for the chat: merges a run's stored events with the live stream.
 * Everything here comes from recorded activity; nothing is inferred beyond status.
 */
import type {
  CommitInfo,
  BrowserActivity,
  ContextUsage,
  Plan,
  RunEvent,
  SourceLink,
  StepStatus,
  Subagent,
  Todo,
} from "@kataku/shared-types";
import type { Change, LiveEvent } from "../CodingLive";
import { browserProgress } from "@kataku/shared-types";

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
  promptMessageId?: string | null;
  retryAt?: string | null;
  canResume?: boolean;
  patchReviewRequired?: boolean;
  events?: RunEvent[];
};

export type Approval = {
  id: string;
  conversationId?: string;
  runId?: string | null;
  toolCallId?: string | null;
  status: string;
  kind?: string;
  toolName?: string | null;
  command?: string;
  cwd?: string;
  result?: string | null;
  error?: string | null;
  expiresAt?: string;
  createdAt?: string;
  baseVersion?: string;
};

export type ViewStatus = StepStatus | "stopped";

export type StepView = {
  kind: "tool";
  id: string;
  toolName: string;
  detail?: string;
  args?: Record<string, unknown>;
  status: ViewStatus;
  output?: string;
  error?: string;
  stack?: string;
  exitCode?: number;
  durationMs?: number;
  sources?: SourceLink[];
  commit?: CommitInfo;
  task?: string;
  /** Live stdout and stderr of a command, in arrival order. */
  log?: string;
  at: string;
};

export type ReasoningView = {
  kind: "reasoning";
  id: string;
  text: string;
  durationMs?: number;
  streaming: boolean;
  at: string;
};

export type RunView = {
  items: (StepView | ReasoningView)[];
  steps: StepView[];
  clarificationEvent?: RunEvent;
  plan?: Plan;
  todos?: Todo[];
  subagents: Record<string, Subagent>;
  sources: SourceLink[];
  browserActivities?: Array<{id:string;at:string;activity:BrowserActivity}>;
  changes: Change[];
  failure?: { message: string; stack?: string };
  active: boolean;
};

export const ACTIVE_STATUSES = ["queued", "running", "retrying"];

export function resumedRun(run: CodingRun, status: "queued" | "running", messageId?: string): CodingRun {
  return {
    ...run,
    status,
    canResume: false,
    ...(messageId && { promptMessageId: messageId, assistantMessageId: null }),
  };
}

// Older servers kept the clarification's assistant ID while the follow-up was running.
export function linkResumedRuns(runs: CodingRun[], live: LiveEvent[], messages: { id: string; role: string }[]) {
  return runs.map(run => {
    if (!run.assistantMessageId || !ACTIVE_STATUSES.includes(run.status)) return run;
    for (let i = live.length - 1; i >= 0; i--) {
      const event = live[i];
      if (event.runId !== run.id || event.kind !== "run.resumed" || !event.payload.messageId) continue;
      const prompt = messages.findIndex(message => message.id === event.payload.messageId && message.role === "user");
      const previous = messages.findIndex(message => message.id === run.assistantMessageId);
      if (previous >= 0 && prompt > previous) {
        return { ...run, promptMessageId: event.payload.messageId, assistantMessageId: null };
      }
      break;
    }
    return run;
  });
}

/** Bookkeeping tools whose effect is shown by the plan, queue or the answer itself. */
const HIDDEN_TOOLS = new Set(["update_plan", "update_todos", "ask_clarification"]);

export function liveRunEvent(event: LiveEvent): RunEvent | null {
  if (event.kind !== "tool.started" && event.kind !== "tool.completed" && event.kind !== "activity") {
    return null;
  }
  const payload = event.payload as unknown as RunEvent;
  return typeof payload.type === "string" ? payload : null;
}

function eventKey(event: RunEvent): string | null {
  switch (event.type) {
    case "tool_started":
    case "tool_finished":
    case "subagent":
    case "browser_activity":
      return `${event.type}:${event.toolCallId ?? event.at}`;
    case "reasoning":
      return `reasoning:${event.at}`;
    case "plan":
    case "queue":
    case "clarification":
    case "usage":
    case "failed":
      return event.type;
    default:
      return null;
  }
}

/** One event per thing, keeping the newest; stored and live copies of the same event collapse. */
export function mergeEvents(stored: RunEvent[], live: RunEvent[]): Map<string, RunEvent> {
  const merged = new Map<string, RunEvent>();
  for (const event of [...stored, ...live]) {
    const key = eventKey(event);
    if (!key) continue;
    const current = merged.get(key);
    if (!current || event.at >= current.at) merged.set(key, event);
  }
  return merged;
}

function approvalStatus(status: string): ViewStatus {
  if (status === "executed") return "done";
  if (status === "approved") return "running";
  if (status === "rejected") return "rejected";
  if (status === "expired") return "expired";
  if (status === "failed") return "failed";
  return "approval_required";
}

/** Reasoning still arriving for this run: deltas after the last model request without a final block. */
function streamingReasoning(live: LiveEvent[]): { text: string; at: string } | null {
  let start = live.length - 1;
  while (start >= 0 && live[start]!.kind !== "model.waiting") start--;
  let text = "";
  for (const event of live.slice(start + 1)) {
    if (event.kind === "reasoning.delta") text += event.payload.text ?? "";
    else if (liveRunEvent(event)?.type === "reasoning") return null;
    else if (event.kind.startsWith("run.")) return null;
  }
  return text ? { text, at: new Date(8640000000000000).toISOString() } : null;
}

export function buildRunView(run: CodingRun, allLive: LiveEvent[], approvals: Approval[] = []): RunView {
  const live = allLive.filter((event) => event.runId === run.id);
  const active = ACTIVE_STATUSES.includes(run.status);
  const events = mergeEvents(
    run.events ?? [],
    live.map(liveRunEvent).filter((event): event is RunEvent => event !== null),
  );

  const logs = new Map<string, string>();
  for (const event of live) {
    if (!event.kind.startsWith("log.") || !event.payload.task) continue;
    logs.set(event.payload.task, (logs.get(event.payload.task) ?? "") + (event.payload.text ?? ""));
  }

  const calls = new Map<string, { started?: RunEvent; finished?: RunEvent }>();
  const reasoning: ReasoningView[] = [];
  const subagents: Record<string, Subagent> = {};
  const browserActivities:Array<{id:string;at:string;activity:BrowserActivity}>=[];
  let plan: Plan | undefined;
  let todos: Todo[] | undefined;
  let clarificationEvent: RunEvent | undefined;
  let failure: RunView["failure"];
  for (const [key, event] of events) {
    if (event.type === "tool_started" || event.type === "tool_finished") {
      const id = event.toolCallId ?? key;
      const call = calls.get(id) ?? {};
      if (event.type === "tool_started") call.started = event;
      else call.finished = event;
      calls.set(id, call);
    } else if (event.type === "reasoning" && event.text) {
      reasoning.push({ kind: "reasoning", id: key, text: event.text, durationMs: event.durationMs, streaming: false, at: event.at });
    } else if(event.type==='browser_activity'&&event.browserActivity) {
      browserActivities.push({id:event.toolCallId??key,at:event.at,activity:event.browserActivity});
    } else if (event.type === "subagent" && event.subagent) {
      subagents[event.toolCallId ?? event.subagent.id] = event.subagent;
    } else if (event.type === "plan") plan = event.plan;
    else if (event.type === "queue") todos = event.todos;
    else if (event.type === "clarification") clarificationEvent = event;
    else if (event.type === "failed") failure = { message: event.error ?? "Gagal", stack: event.stack };
  }

  const steps: StepView[] = [];
  for (const [id, { started, finished }] of calls) {
    const toolName = finished?.toolName ?? started?.toolName ?? "tool";
    if (HIDDEN_TOOLS.has(toolName)) continue;
    let status: ViewStatus = finished
      ? ((finished.status as ViewStatus | undefined) ?? "done")
      : active ? "running" : "stopped";
    let error = finished?.error;
    if (status === "approval_required") {
      const approval = approvals.find((item) => item.toolCallId === id);
      // Shell approvals are not linked to a tool call; their confirmation card stands for the step.
      if (!approval && toolName === "run_shell_command") continue;
      if (approval) {
        status = approvalStatus(approval.status);
        error = approval.error ?? (status === "approval_required" ? error : undefined);
      }
    }
    steps.push({
      kind: "tool",
      id,
      toolName,
      detail: started?.detail,
      args: started?.args,
      status,
      output: finished?.output,
      error,
      stack: finished?.stack,
      exitCode: finished?.exitCode,
      durationMs: finished?.durationMs,
      sources: finished?.sources,
      commit: finished?.commit,
      task: started?.task,
      log: logs.get(id),
      at: started?.at ?? finished?.at ?? "",
    });
  }

  const streaming = active ? streamingReasoning(live) : null;
  if (streaming) {
    reasoning.push({ kind: "reasoning", id: "reasoning:streaming", text: streaming.text, streaming: true, at: streaming.at });
  }
  const items = [...steps, ...reasoning].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));

  const sources = new Map<string, SourceLink>();
  for (const step of steps) for (const source of step.sources ?? []) sources.set(source.url, source);
  for (const sub of Object.values(subagents)) {
    for (const source of sub.sources ?? []) sources.set(source.url, source);
  }

  // An error from an attempt that was retried or resumed is history, not the run's outcome.
  if (run.status !== "failed") failure = undefined;
  else if (!failure && run.error) failure = { message: run.error };

  return {
    items,
    steps: steps.sort((a, b) => (a.at < b.at ? -1 : 1)),
    clarificationEvent,
    ...browserProgress([...events.values()], plan, todos),
    subagents,
    sources: [...sources.values()],
    browserActivities,
    changes: mergeChanges(
      live.filter((event) => event.kind === "diff.applied").flatMap((event) => event.payload.changes ?? []),
    ),
    failure,
    active,
  };
}

/** One entry per file, in the order the files were first touched. */
export function mergeChanges(changes: Change[]): Change[] {
  const files = new Map<string, Change>();
  for (const change of changes) {
    const current = files.get(change.path);
    if (!current) files.set(change.path, { ...change });
    else {
      files.set(change.path, {
        path: change.path,
        // A file created in this run stays new even when edited again.
        action: current.action === "create" && change.action !== "delete" ? "create" : change.action,
        added: current.added + change.added,
        removed: current.removed + change.removed,
        patch: [current.patch, change.patch].filter(Boolean).join("\n"),
      });
    }
  }
  return [...files.values()];
}

export type TreeEntry = { name: string; path: string; children?: TreeEntry[] };

export function buildTree(paths: string[]): TreeEntry[] {
  const root: TreeEntry[] = [];
  for (const path of paths) {
    const parts = path.split("/").filter(Boolean);
    let level = root;
    for (let index = 0; index < parts.length; index++) {
      const current = parts.slice(0, index + 1).join("/");
      const folder = index < parts.length - 1;
      let entry = level.find((item) => item.name === parts[index] && Boolean(item.children) === folder);
      if (!entry) {
        entry = { name: parts[index]!, path: current, ...(folder ? { children: [] } : {}) };
        level.push(entry);
      }
      if (entry.children) level = entry.children;
    }
  }
  const sort = (entries: TreeEntry[]) => {
    entries.sort((a, b) => Number(Boolean(b.children)) - Number(Boolean(a.children)) || a.name.localeCompare(b.name));
    for (const entry of entries) if (entry.children) sort(entry.children);
    return entries;
  };
  return sort(root);
}

export type StackFrame = { fn?: string; file: string; line: number; column?: number; internal: boolean };
export type ParsedStack = { message: string; frames: StackFrame[] };

const JS_FRAME = /^\s*at (?:(.+?) \()?((?:[a-z]+:)?[^()]+?):(\d+):(\d+)\)?\s*$/;
const PY_FRAME = /^\s*File "(.+)", line (\d+)(?:, in (.+))?\s*$/;
const internalFile = (file: string) => /node_modules|^node:|^native$|site-packages|^internal\//.test(file);

/** Reads a JavaScript or Python stack trace. Returns null when the text has no stack frames. */
export function parseStack(text: string): ParsedStack | null {
  const lines = text.split("\n");
  const frames: StackFrame[] = [];
  let firstFrame = -1;
  let lastFrame = -1;
  let python = false;
  lines.forEach((line, index) => {
    const js = JS_FRAME.exec(line);
    const py = js ? null : PY_FRAME.exec(line);
    if (!js && !py) return;
    if (firstFrame < 0) firstFrame = index;
    lastFrame = index;
    if (js) {
      frames.push({ fn: js[1], file: js[2]!, line: Number(js[3]), column: Number(js[4]), internal: internalFile(js[2]!) });
    } else {
      python = true;
      frames.push({ fn: py![3], file: py![1]!, line: Number(py![2]), internal: internalFile(py![1]!) });
    }
  });
  if (!frames.length) return null;
  const errorLine = /^\s*[\w.]*(?:Error|Exception)\b.*|^\s*error:.*/i;
  // JavaScript prints the error above its frames; Python prints it below them.
  const candidates = python ? lines.slice(lastFrame + 1) : lines.slice(0, firstFrame).reverse();
  const message = candidates.find((line) => errorLine.test(line)) ?? candidates.find((line) => line.trim()) ?? "Stack trace";
  return { message: message.trim(), frames };
}

/** Token use of the most recent model request in the conversation. */
export function latestUsage(runs: CodingRun[], live: LiveEvent[]): ContextUsage | undefined {
  const ids = new Set(runs.map((run) => run.id));
  const events = [
    ...runs.flatMap((run) => run.events ?? []),
    ...live.filter((event) => !event.runId || ids.has(event.runId)).map(liveRunEvent),
  ];
  let latest: RunEvent | undefined;
  for (const event of events) {
    if (event?.type === "usage" && event.usage && (!latest || event.at >= latest.at)) latest = event;
  }
  return latest?.usage;
}

export type GraphNode = {
  id: string;
  label: string;
  sub?: string;
  status: ViewStatus;
  x: number;
  y: number;
};
export type Graph = { nodes: GraphNode[]; edges: [string, string][]; width: number; height: number };

export const NODE_WIDTH = 208;
export const NODE_HEIGHT = 56;
const ROW = 84;
const COLUMN = 256;

/** Read-only graph of one run: the agent, its tool steps in order, and any subagent's steps. */
export function buildGraph(
  view: RunView,
  runStatus: string,
  agentName: string,
  label: (toolName: string) => string,
): Graph {
  const state: ViewStatus = view.active ? "running" : runStatus === "failed" ? "failed"
    : runStatus === "cancelled" ? "stopped" : "done";
  const nodes: GraphNode[] = [{ id: "agent", label: agentName, sub: "Agent", status: state, x: 0, y: 0 }];
  const edges: [string, string][] = [];
  let previous = "agent";
  let y = ROW;
  for (const step of view.steps) {
    const sub = view.subagents[step.id];
    nodes.push({
      id: step.id,
      label: sub ? sub.name : label(step.toolName),
      sub: sub ? "Subagent" : step.detail,
      status: step.status,
      x: 0,
      y,
    });
    edges.push([previous, step.id]);
    previous = step.id;
    let childY = y;
    let parent = step.id;
    for (const child of sub?.steps ?? []) {
      const id = `${step.id}/${child.toolCallId}`;
      nodes.push({ id, label: label(child.toolName), sub: child.detail, status: child.status, x: COLUMN, y: childY });
      edges.push([parent, id]);
      parent = id;
      childY += ROW;
    }
    y = Math.max(y + ROW, childY);
  }
  return {
    nodes,
    edges,
    width: Math.max(...nodes.map((node) => node.x)) + NODE_WIDTH,
    height: Math.max(...nodes.map((node) => node.y)) + NODE_HEIGHT,
  };
}
