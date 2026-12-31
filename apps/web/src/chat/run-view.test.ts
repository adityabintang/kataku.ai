/// <reference types="bun-types" />
import { expect, test } from "bun:test";
import type { RunEvent } from "@kataku/shared-types";
import { groupTranscript } from "../chatTranscript";
import type { LiveEvent } from "../CodingLive";
import { parseUserMessage, replaceUserText } from "./message-text";
import { buildGraph, buildRunView, buildTree, latestUsage, linkResumedRuns, resumedRun, mergeChanges, parseStack } from "./run-view";

const at = (second: number) => `2026-01-01T00:00:0${second}.000Z`;
const live = (id: number, kind: string, payload: object = {}, runId = "r"): LiveEvent => ({
  id: String(id), runId, kind, payload: payload as LiveEvent["payload"],
});
const started = (id: string, toolName: string, second: number): RunEvent =>
  ({ type: "tool_started", toolCallId: id, toolName, at: at(second) });
const finished = (id: string, toolName: string, status: string, second: number): RunEvent =>
  ({ type: "tool_finished", toolCallId: id, toolName, status, at: at(second) });

test('browser activity is identical on SSE replay and stored history without duplicates',()=>{
  const event:RunEvent={type:'browser_activity',toolCallId:'capture-1',at:at(1),browserActivity:{engine:'blood',action:'screenshot',url:'https://example.com/',title:'Example',durationMs:23,screenshotId:'shot-1',width:1440,height:900}};
  const replay=buildRunView({id:'r',status:'running',events:[event]},[live(1,'activity',event)]);
  const stored=buildRunView({id:'r',status:'completed',events:[event]},[]);
  expect(replay.browserActivities).toEqual(stored.browserActivities);
  expect(stored.browserActivities).toHaveLength(1);
  expect(stored.browserActivities?.[0]?.activity.screenshotId).toBe('shot-1');
});

test("browser plan and queue advance together on success and survive stale SSE replay", () => {
  const labels = ["Buka https://example.com/ di browser", "Klik Next ke halaman kedua",
    "Scroll ke bawah dan baca konten", "Ambil screenshot halaman kedua dan URL sumber", "Kirim laporan"];
  const events: RunEvent[] = [
    { type: "plan", at: at(0), plan: { title: "Research", steps: labels.map(title => ({ title, status: "pending" })) } },
    { type: "queue", at: at(0), todos: labels.map(content => ({ content, status: "pending" })) },
  ];
  const run = { id: "r", status: "running", events };
  const count = (view: ReturnType<typeof buildRunView>) => [
    view.plan?.steps.filter(s => s.status === "completed").length,
    view.todos?.filter(s => s.status === "completed").length,
  ];
  const stream: LiveEvent[] = [];
  for (const [i, action] of ["open_url", "click", "scroll", "screenshot", "screenshot"].entries()) {
    const id = String(i);
    const activity: RunEvent = { type: "browser_activity", at: at(i + 1), toolCallId: id,
      browserActivity: { engine: "blood", action, durationMs: 10,
        url: i ? "https://example.com/page/2/" : "https://example.com/",
        screenshotId: action === "screenshot" ? "png" : undefined } };
    const result = { ...finished(id, "computer_use", i === 3 ? "failed" : "done", i + 1), output: "Halaman: Example" };
    stream.push(live(i * 2, "activity", activity), live(i * 2 + 1, "tool.completed", result));
    const expected = [1, 2, 3, 3, 4][i];
    expect(count(buildRunView(run, stream))).toEqual([expected, expected]);
  }
  const stored = { ...run, status: "completed", events: [...events, ...stream.map(e => e.payload as unknown as RunEvent)] };
  expect(count(buildRunView(stored, []))).toEqual([4, 4]);
  expect(count(buildRunView(stored, stream))).toEqual([4, 4]);
  expect(count(buildRunView(run, []))).toEqual([0, 0]);
});

test("stored and live copies of an event collapse and the newest wins", () => {
  const view = buildRunView(
    { id: "r", status: "completed", events: [started("a", "git_push", 1), finished("a", "git_push", "done", 5)] },
    [
      live(1, "tool.started", started("a", "git_push", 1)),
      live(2, "tool.completed", finished("a", "git_push", "approval_required", 2)),
      live(3, "tool.completed", finished("x", "file_read", "done", 2), "other"),
    ],
  );
  expect(view.steps.map((step) => [step.id, step.status])).toEqual([["a", "done"]]);
});

test("the latest structured clarification replaces its pending copy", () => {
  const question: RunEvent = {
    type: "clarification",
    toolCallId: "ask-1",
    at: at(1),
    clarification: {
      question: "Which platform?",
      options: [{ label: "Web" }, { label: "Mobile" }],
      allowCustom: true,
      status: "pending",
    },
  };
  const answered: RunEvent = {
    ...question,
    at: at(2),
    clarification: { ...question.clarification!, status: "answered" },
  };
  const view = buildRunView(
    { id: "r", status: "queued", events: [question] },
    [live(1, "activity", answered)],
  );
  expect(view.clarificationEvent?.clarification?.status).toBe("answered");
});

test("an unfinished step is running only while the run is, and never reported as done", () => {
  const events = [started("a", "file_read", 1), started("p", "update_plan", 2)];
  expect(buildRunView({ id: "r", status: "running", events }, []).steps.map((step) => step.status)).toEqual(["running"]);
  expect(buildRunView({ id: "r", status: "cancelled", events }, []).steps.map((step) => step.status)).toEqual(["stopped"]);
});

test("approval state comes from the matching decision", () => {
  const run = { id: "r", status: "waiting", events: [started("a", "git_push", 1), finished("a", "git_push", "approval_required", 2)] };
  const status = (decision: string) =>
    buildRunView(run, [], [{ id: "p", toolCallId: "a", status: decision }]).steps[0]!.status;
  expect([status("pending"), status("rejected"), status("expired"), status("executed")])
    .toEqual(["approval_required", "rejected", "expired", "done"]);
});

test("reasoning streams until its final block arrives", () => {
  const run = { id: "r", status: "running", events: [] };
  const deltas = [live(1, "model.waiting"), live(2, "reasoning.delta", { text: "Saya " }), live(3, "reasoning.delta", { text: "cek" })];
  expect(buildRunView(run, deltas).items).toMatchObject([{ kind: "reasoning", text: "Saya cek", streaming: true }]);
  const done = buildRunView(run, [...deltas, live(4, "activity", { type: "reasoning", text: "Saya cek", at: at(1) })]);
  expect(done.items).toMatchObject([{ text: "Saya cek", streaming: false }]);
});

test("command output, plan, usage and files come from the run's events", () => {
  const view = buildRunView({ id: "r", status: "running", events: [started("c", "command_run", 1)] }, [
    live(1, "log.stdout", { task: "c", text: "satu\n" }),
    live(2, "log.stderr", { task: "c", text: "dua\n" }),
    live(3, "activity", { type: "plan", at: at(2), plan: { title: "R", steps: [] } }),
    live(4, "diff.applied", { changes: [{ path: "a", action: "create", added: 2, removed: 0, patch: "+1" }] }),
  ]);
  expect(view.steps[0]!.log).toBe("satu\ndua\n");
  expect(view.plan?.title).toBe("R");
  expect(view.changes).toHaveLength(1);
  const usage = (second: number, inputTokens: number): RunEvent =>
    ({ type: "usage", at: at(second), usage: { model: "m", inputTokens, outputTokens: 1, estimated: false } });
  expect(latestUsage([{ id: "a", status: "completed", events: [usage(3, 30)] }, { id: "b", status: "completed", events: [usage(1, 10)] }], [])?.inputTokens).toBe(30);
});

test("repeated edits of one file become one tree entry with summed lines", () => {
  const change = (action: string, added: number) => ({ path: "src/a.ts", action, added, removed: 1, patch: "x" });
  expect(mergeChanges([change("create", 2), change("update", 3)])).toMatchObject([{ action: "create", added: 5, removed: 2 }]);
  expect(buildTree(["b.txt", "src/a.ts", "src/lib/c.ts"]).map((entry) => entry.name)).toEqual(["src", "b.txt"]);
});

test("JavaScript and Python stacks are read, ordinary text is not", () => {
  const js = parseStack("TypeError: boom\n    at run (src/a.ts:3:9)\n    at node:internal/x:1:2")!;
  expect(js.message).toBe("TypeError: boom");
  expect(js.frames.map((frame) => [frame.line, frame.internal])).toEqual([[3, false], [1, true]]);
  const python = parseStack('Traceback (most recent call last):\n  File "app.py", line 4, in main\n    go()\nValueError: salah')!;
  expect(python.message).toBe("ValueError: salah");
  expect(python.frames[0]).toMatchObject({ file: "app.py", line: 4, fn: "main" });
  expect(parseStack("3 tes gagal")).toBeNull();
});

test("the run graph keeps subagent steps in their own column without overlap", () => {
  const view = buildRunView({
    id: "r", status: "completed", events: [
      started("d", "delegate_to_agent", 1),
      { type: "subagent", toolCallId: "d", at: at(2), subagent: { id: "d", name: "P", model: "m", task: "t", status: "done", steps: [
        { toolCallId: "1", toolName: "web_search", status: "done" },
        { toolCallId: "2", toolName: "web_search", status: "done" },
      ] } },
      started("e", "file_read", 3),
    ],
  }, []);
  const graph = buildGraph(view, "completed", "Agent", (name) => name);
  const node = (id: string) => graph.nodes.find((item) => item.id === id)!;
  expect(node("d/1").x).toBeGreaterThan(node("d").x);
  expect(node("e").y).toBeGreaterThan(node("d/2").y);
  expect(new Set(graph.nodes.map((item) => `${item.x},${item.y}`)).size).toBe(graph.nodes.length);
});

test("editing a sent message keeps its skill and attached files", () => {
  const content = "/skill riset Cari port\n\n[lampiran: a.txt]\n````\nisi\n````";
  expect(parseUserMessage(content, ["riset"])).toEqual({ skill: "riset", attachments: ["a.txt"], text: "Cari port" });
  expect(replaceUserText(content, "Cari soket", ["riset"])).toBe(content.replace("Cari port", "Cari soket"));
});

test("runs follow their prompt and approvals follow their run across retried turns", () => {
  const messages = [{ id: "u1", role: "user", createdAt: at(1) }, { id: "u2", role: "user", createdAt: at(3) }];
  const { turns } = groupTranscript(
    messages,
    [{ id: "r", createdAt: at(9), promptMessageId: "u1" }],
    [{ id: "p", createdAt: at(9), runId: "r" }],
  );
  expect(turns[0]!.runs).toHaveLength(1);
  expect(turns[0]!.approvals).toHaveLength(1);
});

test("an error from a retried attempt is not shown once the run is no longer failed", () => {
  const events: RunEvent[] = [{ type: "failed", error: "Provider error 503", at: at(1) }];
  for (const status of ["retrying", "running", "completed"]) {
    expect(buildRunView({ id: "r", status, events }, []).failure).toBeUndefined();
  }
  expect(buildRunView({ id: "r", status: "failed", events }, []).failure?.message).toBe("Provider error 503");
});

test("successive clarification answers move the same run and its approvals to the latest user turn", () => {
  const messages = [
    { id: "u1", role: "user" }, { id: "q1", role: "assistant" },
    { id: "u2", role: "user" }, { id: "q2", role: "assistant" },
    { id: "u3", role: "user" },
  ];
  const first = { id: "r", status: "waiting_input", promptMessageId: "u1", assistantMessageId: "q1" };
  const second = resumedRun(first, "queued", "u2");
  expect(second.assistantMessageId).toBeNull();
  expect(groupTranscript(messages.slice(0, 3), [second], []).turns[1].runs).toEqual([second]);
  const third = resumedRun({ ...second, assistantMessageId: "q2" }, "running", "u3");
  const approval = { id: "a", runId: "r" };
  const { turns } = groupTranscript(messages, [third], [approval]);
  expect(turns.map(turn => turn.runs.length)).toEqual([0, 0, 1]);
  expect(turns[2].approvals).toEqual([approval]);
  expect(resumedRun(first, "running").assistantMessageId).toBe("q1");
});

test("an old run uses the latest recorded resume only until its reply arrives", () => {
  const messages = [
    { id: "q", role: "assistant" }, { id: "u", role: "user" }, { id: "reply", role: "assistant" },
  ];
  const events = [live(1, "run.resumed", { messageId: "u" })];
  const run = { id: "r", status: "running", assistantMessageId: "q" };
  expect(linkResumedRuns([run], events, messages)[0].promptMessageId).toBe("u");
  const completed = { ...run, status: "completed", assistantMessageId: "reply" };
  expect(linkResumedRuns([completed], events, messages)).toEqual([completed]);
  expect(linkResumedRuns([run], events, messages.slice(0, 1))).toEqual([run]);
});
