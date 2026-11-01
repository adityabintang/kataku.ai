import { describe, expect, test } from "bun:test";
import { createState, isRepoName, parseGithubRepoUrl, verifyState } from "../github";
import { MemoryWorkspace } from "./adapters/memory";
import {
  type CodingContext,
  type CodingToolEvent,
  CodingToolRuntime,
  DEFAULT_LIMITS,
  describeApproval,
} from "./tools";
import type { GitCredentials, ToolExecutionResult } from "./types";
import { redactSecrets } from "./workspace";

const ctx: CodingContext = { orgId: "o", agentId: "a", userId: "u1", conversationId: "c1" };
const TOKEN = "ghu_abcdefghijklmnopqrstuvwxyz0123456789";

class GitWorkspace extends MemoryWorkspace {
  commits: string[] = [];
  pushes: { branch?: string; token: string }[] = [];
  async commit(input: { message: string }): Promise<ToolExecutionResult> {
    this.commits.push(input.message);
    return { ok: true, stdout: "abc123" };
  }
  async push(input: { branch?: string; token: string }): Promise<ToolExecutionResult> {
    this.pushes.push(input);
    return { ok: true, data: { repository: "me/repo", branch: input.branch ?? "main" } };
  }
}

function setup(creds: GitCredentials | null = { token: TOKEN, login: "me", email: "1+me@x" }) {
  const ws = new GitWorkspace("ws1", { "a.txt": "a" });
  const events: CodingToolEvent[] = [];
  const rt = new CodingToolRuntime(
    async () => ws,
    DEFAULT_LIMITS,
    (e) => events.push(e),
    async () => creds,
  );
  return { rt, ws, events };
}
const call = async (rt: CodingToolRuntime, name: string, args: unknown) =>
  JSON.parse(await rt.run(name, args, ctx));
const callApproved = async (rt: CodingToolRuntime, name: string, args: unknown) =>
  JSON.parse(await rt.runApproved(name, args, ctx));

describe("git_commit", () => {
  test("is local and runs without approval", async () => {
    const { rt, ws } = setup();
    await call(rt, "workspace_create", {});
    const r = await call(rt, "git_commit", { message: "fix: login redirect" });
    expect(r.ok).toBe(true);
    expect(ws.commits).toEqual(["fix: login redirect"]);
  });
  test("rejects an empty message", async () => {
    const { rt } = setup();
    await call(rt, "workspace_create", {});
    expect((await call(rt, "git_commit", { message: "" })).error.code).toBe("invalid_input");
  });
});

describe("git_push", () => {
  test("never pushes before the user approves", async () => {
    const { rt, ws, events } = setup();
    await call(rt, "workspace_create", {});
    const r = await call(rt, "git_push", { branch: "kataku/fix" });
    expect(r.error.code).toBe("approval_required");
    expect(ws.pushes).toEqual([]);
    expect(events.some((e) => e.status === "approval_requested")).toBe(true);
  });

  test("approved push passes the token to the workspace only", async () => {
    const { rt, ws, events } = setup();
    await call(rt, "workspace_create", {});
    const r = await callApproved(rt, "git_push", { branch: "kataku/fix" });
    expect(r.ok).toBe(true);
    expect(ws.pushes).toEqual([{ branch: "kataku/fix", token: TOKEN }]);
    expect(JSON.stringify(r)).not.toContain(TOKEN);
    expect(JSON.stringify(events)).not.toContain(TOKEN);
  });

  test("approved push without a GitHub connection is a clear error", async () => {
    const { rt, ws } = setup(null);
    await call(rt, "workspace_create", {});
    const r = await callApproved(rt, "git_push", { branch: "kataku/fix" });
    expect(r.error.code).toBe("github_not_connected");
    expect(ws.pushes).toEqual([]);
  });

  test.each(["-delete", "a..b", "x y", "feat/", "../x", "a;rm", "main.lock", "--force"])(
    "rejects unsafe branch %p",
    async (branch) => {
      const { rt, ws } = setup();
      await call(rt, "workspace_create", {});
      expect((await callApproved(rt, "git_push", { branch })).error.code).toBe("invalid_input");
      expect(ws.pushes).toEqual([]);
    },
  );

  test("the approval card states the target branch", () => {
    expect(describeApproval("git_push", { branch: "kataku/fix" })).toBe(
      "git push origin HEAD:kataku/fix",
    );
    expect(describeApproval("git_push", {})).toContain("(branch aktif)");
    expect(describeApproval("apply_patch", {})).toBe("Ubah file di workspace");
    expect(describeApproval("apply_patch", { ops: [{ path: "landing/index.html" }] })).toBe(
      "Ubah file: landing/index.html",
    );
    expect(describeApproval("command_run", { command: "bun test", cwd: "apps/server" })).toBe(
      "bun test (di apps/server)",
    );
  });

  test("a workspace without push support reports it instead of crashing", async () => {
    const rt = new CodingToolRuntime(
      async () => new MemoryWorkspace("m", {}),
      DEFAULT_LIMITS,
      () => undefined,
      async () => ({ token: TOKEN, login: "me", email: "e" }),
    );
    await call(rt, "workspace_create", {});
    expect((await callApproved(rt, "git_push", {})).error.code).toBe("invalid_input");
  });
});

describe("secret redaction", () => {
  test("hides GitHub tokens and auth headers", () => {
    const basic = Buffer.from(`x-access-token:${TOKEN}`).toString("base64");
    const out = redactSecrets(
      `${TOKEN} github_pat_11ABCDEFG0123456789_abcdefghijklmnop Authorization: Basic ${basic} raw ${basic}`,
    );
    expect(out).not.toContain("ghu_abc");
    expect(out).not.toContain("github_pat_11");
    expect(out).not.toContain(basic);
  });
});

describe("oauth state", () => {
  test("round-trips for the same user only", () => {
    const s = createState("user-1");
    expect(verifyState(s, "user-1")).toBe(true);
    expect(verifyState(s, "user-2")).toBe(false);
  });
  test("expires and rejects tampering", () => {
    const now = Date.now();
    const s = createState("user-1", now);
    expect(verifyState(s, "user-1", now + 11 * 60_000)).toBe(false);
    const [body, sig] = s.split(".");
    const forged = `${Buffer.from(`user-2.${now + 60_000}.x`).toString("base64url")}.${sig}`;
    expect(verifyState(forged, "user-2")).toBe(false);
    expect(verifyState(`${body}.`, "user-1")).toBe(false);
    expect(verifyState("garbage", "user-1")).toBe(false);
  });
});

describe("github url parsing", () => {
  test("accepts plain github.com repo urls", () => {
    expect(parseGithubRepoUrl("https://github.com/me/repo.git")).toEqual({
      owner: "me",
      repo: "repo",
    });
    expect(parseGithubRepoUrl("https://github.com/me/repo")).toEqual({ owner: "me", repo: "repo" });
  });
  test.each([
    "http://github.com/me/repo",
    "https://evil.com/me/repo",
    "https://github.com.evil.com/me/repo",
    "https://tok@github.com/me/repo",
    "https://github.com/me",
    "https://github.com/me/repo/tree/main",
    "https://github.com/../repo",
    "not a url",
  ])("rejects %p", (url) => {
    expect(parseGithubRepoUrl(url)).toBeNull();
  });
  test("repo names", () => {
    expect(isRepoName("my-repo_1.js")).toBe(true);
    expect(isRepoName("..")).toBe(false);
    expect(isRepoName("a/b")).toBe(false);
  });
});
