import { expect, test } from "bun:test";
import type { Sandbox } from "@daytona/sdk";
import { describeChanges } from "./changes";
import { streamCommand } from "./session";
import { runCodingAgentLoop } from "./agent-run";

test("diff includes additions, removals and version protects against stale edits", () => {
  const files = [
    { path: "index.html", before: null, after: "hello\n" },
    { path: "main.js", before: "one\ntwo\n", after: "one\nthree\n" },
    { path: "old.css", before: "css", after: null },
  ];
  const { version, changes } = describeChanges(files);
  expect(changes.map((c) => [c.action, c.added, c.removed])).toEqual([
    ["Buat", 1, 0],
    ["Ubah", 1, 1],
    ["Hapus", 0, 1],
  ]);
  expect(changes[1]?.patch).toContain("-two\n+three");
  expect(describeChanges(files).version).toBe(version);
  files[0]!.before = "another";
  expect(describeChanges(files).version).not.toBe(version);
});

test("diff redacts secrets and limits stored content", () => {
  const { changes } = describeChanges([
    { path: ".env", before: null, after: "private" },
    { path: "main.ts", before: null, after: "token=secretvalue\n" + "x".repeat(150000) },
  ]);
  expect(changes[0]?.patch).not.toContain("private");
  expect(changes[1]?.patch).not.toContain("secretvalue");
  expect(changes[1]!.patch.length).toBeLessThan(97000);
});

test("approval pauses before another model request", async () => {
  let count = 0;
  const loop = await runCodingAgentLoop({
    messages: [],
    tools: [],
    apiKey: "test",
    model: "test",
    maxRounds: 3,
    pauseForApproval: true,
    provider: {
      async chat() {
        count++;
        return { content: "", toolCalls: [{ name: "apply_patch", arguments: {}, id: "patch" }] };
      },
    },
    runTool: async () => JSON.stringify({ ok: false, error: { code: "approval_required" } }),
  });
  expect(count).toBe(1);
  expect(loop.status).toBe("waiting");
  expect(loop.messages.at(-1)?.toolCallId).toBe("patch");
});

test("command sends both streams before exit and releases session", async () => {
  const trace: string[] = [];
  const sandbox = {
    process: {
      async createSession() {},
      async executeSessionCommand() {
        return { cmdId: "cmd" };
      },
      async getSessionCommandLogs(
        _id: string,
        _cmd: string,
        out: (x: string) => void,
        err: (x: string) => void,
      ) {
        out("start");
        err("problem");
      },
      async getSessionCommand() {
        trace.push("exit");
        return { exitCode: 1 };
      },
      async deleteSession() {
        trace.push("cleanup");
      },
    },
  } as unknown as Sandbox;
  const r = await streamCommand(sandbox, "test", "/tmp", 5000, (kind, text) =>
    trace.push(kind + text),
  );
  expect(r.exitCode).toBe(1);
  expect(trace).toEqual(["stdoutstart", "stderrproblem", "exit", "cleanup"]);
});
