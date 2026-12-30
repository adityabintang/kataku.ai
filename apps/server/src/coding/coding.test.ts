import { describe, expect, test } from "bun:test";
import { MemoryWorkspace } from "./adapters/memory";
import { classifyCommand } from "./policy";
import {
  type CodingContext,
  type CodingToolEvent,
  CodingToolRuntime,
  DEFAULT_LIMITS,
} from "./tools";
import { redactSecrets, resolveWorkspacePath, truncate } from "./workspace";

const ROOT = "/workspace";
const ctxA: CodingContext = { orgId: "orgA", agentId: "a1", userId: "u1", conversationId: "c1" };
const ctxB: CodingContext = { orgId: "orgB", agentId: "a2", userId: "u2", conversationId: "c1" };

function setup(
  limits = DEFAULT_LIMITS,
  handler?: ConstructorParameters<typeof MemoryWorkspace>[2],
) {
  const created: MemoryWorkspace[] = [];
  const events: CodingToolEvent[] = [];
  const rt = new CodingToolRuntime(
    async (ctx) => {
      const ws = new MemoryWorkspace(
        `ws-${ctx.orgId}-${created.length}`,
        { "src/a.ts": "const a = 1;\nconst b = 2;\n", "README.md": "hello" },
        handler,
      );
      created.push(ws);
      return ws;
    },
    limits,
    (e) => events.push(e),
  );
  return { rt, created, events };
}

const call = async (
  rt: CodingToolRuntime,
  name: string,
  args: unknown,
  ctx = ctxA,
  signal?: AbortSignal,
) => JSON.parse(await rt.run(name, args, ctx, signal));
const callApproved = async (rt: CodingToolRuntime, name: string, args: unknown, ctx = ctxA) =>
  JSON.parse(await rt.runApproved(name, args, ctx));

describe("path isolation", () => {
  test.each([
    "../secrets",
    "..\\secrets",
    "C:\\Users\\x",
    "/etc/passwd",
    "a/../../b",
    "\\\\server\\share",
  ])("rejects %s", (p) => {
    expect(() => resolveWorkspacePath(ROOT, p)).toThrow();
  });
  test("accepts inside paths", () => {
    expect(resolveWorkspacePath(ROOT, "src/a.ts")).toBe("/workspace/src/a.ts");
    expect(resolveWorkspacePath(ROOT, "/workspace/src")).toBe("/workspace/src");
    expect(resolveWorkspacePath(ROOT, ".")).toBe(ROOT);
  });
  test("sibling prefix is not inside root", () => {
    expect(() => resolveWorkspacePath(ROOT, "/workspace-evil/x")).toThrow();
  });
});

describe("command policy", () => {
  test.each([
    "git status",
    "git diff",
    "git log --oneline",
    "bun test",
    "bun run typecheck",
    "bun run lint",
    "bun run build",
    "ls src",
  ])("allows %s", (c) => {
    expect(classifyCommand(c).kind).toBe("allow");
  });
  test.each([
    "bun install",
    "npm install",
    "pnpm install",
    "git commit -m x",
    "git push",
    "bun run deploy",
  ])("needs approval: %s", (c) => {
    expect(classifyCommand(c).kind).toBe("approval");
  });
  test.each([
    "rm -rf src",
    "sudo ls",
    "cat /etc/passwd",
    "cat ../x",
    "cat .env",
    "git status; rm x",
    "ls | sh",
    "curl http://169.254.169.254",
    "git -c core.pager=sh log",
    "find . -delete",
    "echo $(whoami)",
    "env",
  ])("denies %s", (c) => {
    expect(classifyCommand(c).kind).toBe("deny");
  });
});

describe("redaction and truncation", () => {
  test("redacts tokens and assignments", () => {
    const out = redactSecrets(
      "key dtn_0a6c9a95e2427c90b0e3f15db0692cf5 and API_KEY=abcdefghijk12345 Bearer abcdefghijklmnopqrstuv",
    );
    expect(out).not.toContain("0a6c9a95");
    expect(out).not.toContain("abcdefghijk12345");
    expect(out).not.toContain("abcdefghijklmnopqrstuv");
  });
  test("truncates", () => {
    const r = truncate("x".repeat(100), 10);
    expect(r.truncated).toBe(true);
    expect(r.text.startsWith("xxxxxxxxxx")).toBe(true);
  });
});

describe("tools with fake workspace", () => {
  test("requires workspace first", async () => {
    const { rt } = setup();
    expect((await call(rt, "file_list", {})).error.code).toBe("no_workspace");
  });

  test("full MVP flow: read, patch, verify, diff", async () => {
    const { rt, created } = setup(undefined, async (cmd) => ({
      exitCode: 0,
      stdout: `ran ${cmd}`,
    }));
    expect((await call(rt, "workspace_create", {})).ok).toBe(true);
    expect((await call(rt, "file_list", { path: "." })).data.map((e: any) => e.name)).toEqual([
      "README.md",
      "src",
    ]);
    const read = await call(rt, "file_read", { path: "src/a.ts", startLine: 2, endLine: 2 });
    expect(read.stdout).toBe("2\tconst b = 2;");
    const found = await call(rt, "file_search", { query: "const b" });
    expect(found.data[0]).toMatchObject({ path: "src/a.ts", line: 2 });

    const patch = await callApproved(rt, "apply_patch", {
      ops: [
        { type: "replace", path: "src/a.ts", oldText: "const b = 2;", newText: "const b = 3;" },
        { type: "write", path: "src/new.ts", content: "export {};\n" },
      ],
    });
    expect(patch.ok).toBe(true);
    expect(created[0]!.snapshot()["src/a.ts"]).toContain("const b = 3;");

    const run = await call(rt, "command_run", { command: "bun run typecheck" });
    expect(run).toMatchObject({ ok: true, exitCode: 0 });
    const status = await call(rt, "git_status", {});
    expect(status.data.changedFiles).toEqual(["src/a.ts", "src/new.ts"]);
    expect((await call(rt, "git_diff", {})).stdout).toContain("+const b = 3;");
  });

  test("patch is atomic and conflicts are explicit", async () => {
    const { rt, created } = setup();
    await call(rt, "workspace_create", {});
    const bad = await callApproved(rt, "apply_patch", {
      ops: [
        { type: "write", path: "x.txt", content: "x" },
        { type: "replace", path: "src/a.ts", oldText: "nope", newText: "y" },
      ],
    });
    expect(bad.error.code).toBe("patch_conflict");
    expect(created[0]!.snapshot()["x.txt"]).toBeUndefined();
    const dup = await callApproved(rt, "apply_patch", {
      ops: [{ type: "replace", path: "src/a.ts", oldText: "const", newText: "let" }],
    });
    expect(dup.error.code).toBe("patch_conflict");
  });

  test("schema validation and path escape surface as errors", async () => {
    const { rt } = setup();
    await call(rt, "workspace_create", {});
    expect((await call(rt, "file_read", {})).error.code).toBe("invalid_input");
    expect((await call(rt, "file_read", { path: "a", startLine: 5, endLine: 2 })).error.code).toBe(
      "invalid_input",
    );
    expect((await call(rt, "file_read", { path: "../etc/passwd" })).error.code).toBe(
      "path_outside_workspace",
    );
    expect(
      (
        await callApproved(rt, "apply_patch", {
          ops: [{ type: "write", path: "/etc/x", content: "" }],
        })
      ).error.code,
    ).toBe("path_outside_workspace");
  });

  test("denied and approval commands are never executed", async () => {
    const { rt, created, events } = setup();
    await call(rt, "workspace_create", {});
    expect((await call(rt, "command_run", { command: "rm -rf /" })).error.code).toBe(
      "command_denied",
    );
    expect((await call(rt, "command_run", { command: "bun install" })).error.code).toBe(
      "approval_required",
    );
    expect(created[0]!.executed).toEqual([]);
    expect(events.some((e) => e.status === "approval_requested")).toBe(true);
  });

  test("non-zero exit is reported, not hidden", async () => {
    const { rt } = setup(undefined, async () => ({ exitCode: 2, stderr: "boom" }));
    await call(rt, "workspace_create", {});
    const r = await call(rt, "command_run", { command: "bun test" });
    expect(r.ok).toBe(false);
    expect(r.exitCode).toBe(2);
    expect(r.error.message).toContain("code 2");
  });

  test("command timeout", async () => {
    const { rt } = setup(undefined, () => new Promise(() => undefined));
    await call(rt, "workspace_create", {});
    const r = await call(rt, "command_run", { command: "bun test", timeoutMs: 1000 });
    expect(r.error.code).toBe("timeout");
  });

  test("output is redacted and truncated", async () => {
    const { rt } = setup(undefined, async () => ({
      exitCode: 0,
      stdout: `token=supersecretvalue123\n${"y".repeat(30_000)}`,
    }));
    await call(rt, "workspace_create", {});
    const r = await call(rt, "command_run", { command: "bun test" });
    expect(r.stdout).not.toContain("supersecretvalue123");
    expect(r.truncated).toBe(true);
  });

  test("cancellation via external signal", async () => {
    const { rt } = setup(undefined, () => new Promise(() => undefined));
    await call(rt, "workspace_create", {});
    const ac = new AbortController();
    const p = call(rt, "command_run", { command: "bun test" }, ctxA, ac.signal);
    setTimeout(() => ac.abort(), 20);
    expect((await p).error.code).toBe("cancelled");
  });

  test("workspace_stop cancels in-flight command and can be reopened", async () => {
    const { rt, created } = setup(undefined, () => new Promise(() => undefined));
    await call(rt, "workspace_create", {});
    const running = call(rt, "command_run", { command: "bun test" });
    await Bun.sleep(20);
    expect((await call(rt, "workspace_stop", {})).ok).toBe(true);
    expect((await running).error.code).toBe("cancelled");
    expect(created[0]!.stopped).toBe(true);
    expect((await call(rt, "file_list", {})).error.code).toBe("no_workspace");
    expect((await call(rt, "workspace_open", {})).data.restarted).toBe(true);
    expect((await call(rt, "file_list", {})).ok).toBe(true);
  });

  test("command and tool call limits", async () => {
    const { rt } = setup({
      ...DEFAULT_LIMITS,
      maxCommandsPerWorkspace: 1,
      maxToolCallsPerWorkspace: 3,
    });
    await call(rt, "workspace_create", {});
    expect((await call(rt, "command_run", { command: "ls" })).ok).toBe(true);
    expect((await call(rt, "command_run", { command: "ls" })).error.code).toBe("command_denied");
    await call(rt, "file_list", {});
    expect((await call(rt, "file_list", {})).error.message).toContain("limit");
  });

  test("destroy removes workspace; TTL sweep destroys expired", async () => {
    const { rt, created } = setup({ ...DEFAULT_LIMITS, workspaceTtlMs: 1000 });
    await call(rt, "workspace_create", {});
    expect(await rt.sweepExpired(Date.now() + 5000)).toBe(1);
    expect(created[0]!.destroyed).toBe(true);
    await call(rt, "workspace_create", {});
    await call(rt, "workspace_destroy", {});
    expect(created[1]!.destroyed).toBe(true);
    expect((await call(rt, "file_list", {})).error.code).toBe("no_workspace");
  });

  test("organizations are isolated and quota-limited", async () => {
    const { rt, created } = setup({ ...DEFAULT_LIMITS, maxWorkspacesPerOrg: 1 });
    await call(rt, "workspace_create", {}, ctxA);
    await call(
      rt,
      "apply_patch",
      { ops: [{ type: "write", path: "secret.txt", content: "A" }] },
      ctxA,
    );
    expect((await call(rt, "file_read", { path: "secret.txt" }, ctxB)).error.code).toBe(
      "no_workspace",
    );
    expect((await call(rt, "workspace_create", {}, ctxB)).ok).toBe(true);
    expect((await call(rt, "file_read", { path: "secret.txt" }, ctxB)).error.code).toBe(
      "not_found",
    );
    expect(created).toHaveLength(2);
    expect(
      (await call(rt, "workspace_create", {}, { ...ctxA, conversationId: "c2" })).error.code,
    ).toBe("command_denied");
  });

  test("audit events carry no secrets", async () => {
    const { rt, events } = setup();
    await call(rt, "workspace_create", {});
    await call(rt, "apply_patch", {
      ops: [{ type: "write", path: "k.txt", content: "API_KEY=abcdefghijk12345" }],
    });
    const dump = JSON.stringify(events);
    expect(dump).not.toContain("abcdefghijk12345");
    expect(events.filter((e) => e.tool === "apply_patch").map((e) => e.status)).toEqual([
      "started",
      "approval_requested",
    ]);
  });
});

describe("approval after workspace was lost", () => {
  const mk = (attach: boolean) => {
    const rt = new CodingToolRuntime(
      async () => new MemoryWorkspace("x", {}),
      DEFAULT_LIMITS,
      undefined,
      undefined,
      attach ? async (_c, id) => new MemoryWorkspace(id, { "a.txt": "hi" }) : undefined,
    );
    return rt;
  };
  test("reattaches using the saved workspace id", async () => {
    const rt = mk(true);
    const r = JSON.parse(await rt.runApproved("file_list", { path: "." }, ctxA, undefined, "ws-old"));
    expect(r.error?.code).not.toBe("no_workspace");
  });
  test("gives an actionable message when it cannot reattach", async () => {
    const rt = mk(false);
    const r = JSON.parse(await rt.runApproved("file_list", {}, ctxA, undefined, "ws-old"));
    expect(r.error.code).toBe("no_workspace");
    expect(r.error.message).toContain("workspace_create");
  });
  test("ledger recovery reattaches once without creating a workspace and keeps organization isolation", async () => {
    let created = 0;
    let attached = 0;
    const rt = new CodingToolRuntime(async () => { created++; return new MemoryWorkspace("unexpected", {}); }, DEFAULT_LIMITS, undefined, undefined,
      async (_ctx, id) => { attached++; return new MemoryWorkspace(id, { "a.txt": "saved" }); });
    expect(await rt.restoreWorkspace(ctxA, "ws-recovered")).toBe(true);
    expect(await rt.restoreWorkspace(ctxA, "ws-recovered")).toBe(true);
    expect(await rt.restoreWorkspace(ctxA, "different-workspace")).toBe(false);
    expect((await call(rt, "file_read", { path: "a.txt" })).stdout).toBe("1\tsaved");
    expect((await call(rt, "file_read", { path: "a.txt" }, ctxB)).error?.code).toBe("no_workspace");
    expect(created).toBe(0);
    expect(attached).toBe(1);
  });
});
