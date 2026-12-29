import { parseGitShow } from "../activity";
import { describeChanges, type Contents } from "../changes";
import { streamCommand } from "../session";
import {
  type Daytona,
  DaytonaError,
  DaytonaNotFoundError,
  DaytonaTimeoutError,
  type Sandbox,
} from "@daytona/sdk";
import { createTaskSandbox } from "../daytona-sandbox";
import { planPatch, sliceLines } from "../patch";
import type {
  ApplyPatchInput,
  CodingWorkspace,
  ExecInput,
  GitCredentials,
  ListFilesInput,
  ReadFileInput,
  RunOptions,
  SearchFilesInput,
  SearchMatch,
  ToolExecutionResult,
} from "../types";
import {
  clampTimeout,
  errorFrom,
  raceAbort,
  relativeToRoot,
  resolveWorkspacePath,
  sanitizeOutput,
  shellQuote,
  toolError,
  WorkspaceError,
} from "../workspace";

const ROOT = "/home/daytona/workspace";
const MAX_READ_BYTES = 1_000_000;

export interface DaytonaWorkspaceOptions {
  snapshot: string;
  taskId: string;
  userId: string;
  repositoryUrl?: string;
  branch?: string;
  /** Used for the clone and as the commit identity. The token is not kept after prepare(). */
  credentials?: GitCredentials;
  ttlMinutes?: number;
  autoStopMinutes?: number;
  /** Block outbound network after setup. Default true. */
  restrictNetwork?: boolean;
}

export class DaytonaWorkspace implements CodingWorkspace {
  readonly rootPath = ROOT;
  networkMode: "restricted" | "open" = "open";
  networkWarning?: string;

  private constructor(private readonly sandbox: Sandbox) {}

  get id(): string {
    return this.sandbox.id;
  }

  static async create(daytona: Daytona, opts: DaytonaWorkspaceOptions): Promise<DaytonaWorkspace> {
    const sandbox = await createTaskSandbox(daytona, opts.snapshot, {
      taskId: opts.taskId,
      userId: opts.userId,
      ...(opts.ttlMinutes !== undefined ? { ttlMinutes: opts.ttlMinutes } : {}),
      ...(opts.autoStopMinutes !== undefined ? { autoStopMinutes: opts.autoStopMinutes } : {}),
    });
    const ws = new DaytonaWorkspace(sandbox);
    try {
      await ws.prepare(opts);
    } catch (err) {
      await sandbox.delete(60).catch(() => undefined);
      throw err;
    }
    return ws;
  }

  static async attach(daytona: Daytona, sandboxId: string): Promise<DaytonaWorkspace> {
    const sandbox = await daytona.get(sandboxId);
    if (sandbox.state !== "started") await sandbox.start(60);
    return new DaytonaWorkspace(sandbox);
  }

  private async prepare(opts: DaytonaWorkspaceOptions): Promise<void> {
    if (opts.repositoryUrl) {
      if (/^https?:\/\/[^/]*@/.test(opts.repositoryUrl)) {
        throw new WorkspaceError("invalid_input", "repositoryUrl must not embed credentials.");
      }
      const creds = opts.credentials;
      await this.sandbox.git.clone(
        opts.repositoryUrl,
        ROOT,
        opts.branch,
        undefined,
        creds ? "x-access-token" : undefined,
        creds?.token,
      );
      const name = creds?.login ?? "kataku-agent";
      const email = creds?.email ?? "agent@kataku.local";
      const cfg = await this.sandbox.process.executeCommand(
        `git config user.name ${shellQuote(name)} && git config user.email ${shellQuote(email)}`,
        ROOT,
        undefined,
        30,
      );
      if (cfg.exitCode !== 0)
        throw new WorkspaceError(
          "backend_error",
          `Git identity setup failed: ${sanitizeOutput(cfg.result).text}`,
        );
    } else {
      const init = await this.sandbox.process.executeCommand(
        `mkdir -p ${ROOT} && cd ${ROOT} && git init -q && git config user.email agent@kataku.local && git config user.name kataku-agent && git commit -q --allow-empty -m init`,
        undefined,
        undefined,
        60,
      );
      if (init.exitCode !== 0)
        throw new WorkspaceError(
          "backend_error",
          `Workspace init failed: ${sanitizeOutput(init.result).text}`,
        );
    }
    if (opts.restrictNetwork !== false) {
      try {
        await this.sandbox.updateNetworkSettings({ networkBlockAll: true });
        this.networkMode = "restricted";
      } catch (err) {
        this.networkWarning = `Network restriction could not be applied: ${err instanceof Error ? err.message : String(err)}`;
      }
    }
  }

  async setNetwork(mode: "restricted" | "open"): Promise<void> {
    await this.sandbox.updateNetworkSettings({ networkBlockAll: mode === "restricted" });
    this.networkMode = mode;
  }

  private async run(command: string, cwd: string, timeoutMs: number, signal?: AbortSignal) {
    return raceAbort(
      this.sandbox.process.executeCommand(command, cwd, undefined, Math.ceil(timeoutMs / 1000)),
      signal,
    );
  }

  async exec(input: ExecInput, opts?: RunOptions): Promise<ToolExecutionResult> {
    const started = Date.now();
    const timeout = clampTimeout(input.timeoutMs);
    try {
      const cwd = resolveWorkspacePath(ROOT, input.cwd ?? ".");
      const res = opts?.log
        ? await streamCommand(this.sandbox, input.command, cwd, timeout, opts.log, opts.signal)
        : await this.run(input.command, cwd, timeout, opts?.signal);
      const out = sanitizeOutput(res.result ?? "");
      return {
        ok: res.exitCode === 0,
        stdout: out.text,
        exitCode: res.exitCode,
        durationMs: Date.now() - started,
        truncated: out.truncated,
        ...(res.exitCode === 0
          ? {}
          : {
              error: {
                code: "backend_error" as const,
                message: `Command exited with code ${res.exitCode}.`,
              },
            }),
      };
    } catch (err) {
      if (err instanceof DaytonaTimeoutError) {
        return {
          ...toolError("timeout", `Command timed out after ${timeout}ms.`),
          durationMs: Date.now() - started,
        };
      }
      return errorFrom(err);
    }
  }

  async list(input: ListFilesInput, opts?: RunOptions): Promise<ToolExecutionResult> {
    try {
      const abs = resolveWorkspacePath(ROOT, input.path);
      const files = await raceAbort(this.sandbox.fs.listFiles(abs), opts?.signal);
      const entries = files
        .filter((f) => f.name !== ".git")
        .map((f) => ({
          name: f.name,
          isDir: Boolean(f.isDir),
          ...(f.isDir ? {} : { size: f.size }),
        }))
        .sort((a, b) => a.name.localeCompare(b.name));
      return { ok: true, data: entries };
    } catch (err) {
      if (isNotFound(err)) return toolError("not_found", `Directory not found: ${input.path}`);
      return errorFrom(err);
    }
  }

  async readFile(input: ReadFileInput, opts?: RunOptions): Promise<ToolExecutionResult> {
    try {
      const abs = resolveWorkspacePath(ROOT, input.path);
      const buf = await raceAbort(this.sandbox.fs.downloadFile(abs), opts?.signal);
      if (buf.length > MAX_READ_BYTES && input.startLine === undefined) {
        return toolError(
          "invalid_input",
          `File is ${buf.length} bytes; pass startLine/endLine to read a range.`,
        );
      }
      const { text, totalLines } = sliceLines(buf.toString("utf8"), input.startLine, input.endLine);
      const out = sanitizeOutput(text);
      return { ok: true, stdout: out.text, truncated: out.truncated, data: { totalLines } };
    } catch (err) {
      if (isNotFound(err)) return toolError("not_found", `File not found: ${input.path}`);
      return errorFrom(err);
    }
  }

  async search(input: SearchFilesInput, opts?: RunOptions): Promise<ToolExecutionResult> {
    try {
      const abs = resolveWorkspacePath(ROOT, input.path ?? ".");
      const max = input.maxResults ?? 50;
      const cmd = `grep -rnIF --exclude-dir=node_modules --exclude-dir=.git -m 20 -e ${shellQuote(input.query)} -- ${shellQuote(abs)}`;
      const res = await this.run(cmd, ROOT, 30_000, opts?.signal);
      if (res.exitCode > 1)
        return toolError("backend_error", sanitizeOutput(res.result ?? "").text || "search failed");
      const matches: SearchMatch[] = [];
      for (const line of (res.result ?? "").split("\n")) {
        const m = /^(.*?):(\d+):(.*)$/.exec(line);
        if (!m) continue;
        matches.push({
          path: relativeToRoot(ROOT, m[1]!),
          line: Number(m[2]),
          text: m[3]!.slice(0, 300),
        });
        if (matches.length >= max) break;
      }
      return { ok: true, data: matches, truncated: matches.length >= max };
    } catch (err) {
      return errorFrom(err);
    }
  }

  private async contents(abs: string, opts?: RunOptions) {
    try {
      const data = await raceAbort(this.sandbox.fs.downloadFile(abs), opts?.signal);
      if (data.length > MAX_READ_BYTES || data.includes(0))
        throw new WorkspaceError("invalid_input", "File terlalu besar atau biner.");
      return data.toString("utf8");
    } catch (err) {
      if (isNotFound(err)) return null;
      throw err;
    }
  }

  private async preparePatch(input: ApplyPatchInput, opts?: RunOptions) {
    const old = new Map<string, string | null>();
    const plan = await planPatch(ROOT, input.ops, async (abs) => {
      const text = await this.contents(abs, opts);
      old.set(abs, text);
      return text;
    });
    const files: Contents[] = plan.map((c) => ({
      path: c.rel,
      before: old.get(c.abs) ?? null,
      after: c.content ?? null,
    }));
    return { plan, files };
  }

  async propose(input: ApplyPatchInput, opts?: RunOptions) {
    return describeChanges((await this.preparePatch(input, opts)).files);
  }

  async applyPatch(input: ApplyPatchInput, opts?: RunOptions): Promise<ToolExecutionResult> {
    try {
      const { plan, files } = await this.preparePatch(input, opts);
      const proposal = describeChanges(files);
      if (opts?.patchResult && opts.baseVersion !== proposal.version) {
        opts.patchResult(proposal,true);
        return toolError(
          "patch_conflict",
          "File berubah. Periksa diff terbaru dan setujui kembali.",
        );
      }
      const actual: Contents[] = [];
      try {
        for (const [i, c] of plan.entries()) {
          if (c.action === "delete") {
            await this.sandbox.fs.deleteFile(c.abs);
          } else {
            const dir = c.abs.slice(0, c.abs.lastIndexOf("/"));
            await this.sandbox.process.executeCommand(
              `mkdir -p ${shellQuote(dir)}`,
              ROOT,
              undefined,
              30,
            );
            await this.sandbox.fs.uploadFile(Buffer.from(c.content ?? "", "utf8"), c.abs);
          }
          const after = await this.contents(c.abs, opts);
          actual.push({ ...files[i]!, after });
          if (after !== files[i]!.after)
            throw new WorkspaceError("patch_conflict", "Isi file tidak sesuai setelah disimpan.");
        }
      } finally {
        if (actual.length) opts?.patchResult?.(describeChanges(actual));
      }
      opts?.appliedFiles?.(actual);
      return {
        ok: true,
        data: plan.map((c) => ({ path: c.rel, action: c.action, created: c.created })),
      };
    } catch (err) {
      return errorFrom(err);
    }
  }

  async status(opts?: RunOptions): Promise<ToolExecutionResult> {
    try {
      const res = await this.run("git status --porcelain", ROOT, 30_000, opts?.signal);
      if (res.exitCode !== 0)
        return toolError("backend_error", sanitizeOutput(res.result ?? "").text);
      const lines = (res.result ?? "").split("\n").filter(Boolean);
      return {
        ok: true,
        stdout: lines.join("\n"),
        data: { changedFiles: lines.map((l) => l.slice(3)) },
      };
    } catch (err) {
      return errorFrom(err);
    }
  }

  async diff(opts?: RunOptions): Promise<ToolExecutionResult> {
    try {
      const res = await this.run("git add -N . && git diff HEAD", ROOT, 30_000, opts?.signal);
      if (res.exitCode !== 0)
        return toolError("backend_error", sanitizeOutput(res.result ?? "").text);
      const out = sanitizeOutput(res.result ?? "");
      return { ok: true, stdout: out.text, truncated: out.truncated };
    } catch (err) {
      return errorFrom(err);
    }
  }

  async commit(input: { message: string }, opts?: RunOptions): Promise<ToolExecutionResult> {
    const started = Date.now();
    try {
      const res = await this.run(
        `git add -A && git commit -q -m ${shellQuote(input.message)} && git log -1 --stat --format=%h%n%s`,
        ROOT,
        60_000,
        opts?.signal,
      );
      const out = sanitizeOutput(res.result ?? "");
      if (res.exitCode !== 0)
        return toolError("invalid_input", out.text || "Tidak ada perubahan untuk di-commit.");
      // Structured details for the chat commit card. The commit already exists if this fails.
      const show = await this.run(
        "git -c core.quotepath=off show --no-renames --format=%H%x1f%h%x1f%an%x1f%aI%x1f%s --numstat HEAD && echo ---- && git -c core.quotepath=off show --no-renames --format= --name-status HEAD",
        ROOT,
        30_000,
        opts?.signal,
      ).catch(() => undefined);
      const commit = show?.exitCode === 0 ? parseGitShow(show.result ?? "") : undefined;
      return {
        ok: true,
        stdout: out.text,
        durationMs: Date.now() - started,
        ...(commit ? { data: { commit } } : {}),
      };
    } catch (err) {
      return errorFrom(err);
    }
  }

  async push(
    input: { branch?: string; token: string },
    opts?: RunOptions,
  ): Promise<ToolExecutionResult> {
    const started = Date.now();
    const previousMode = this.networkMode;
    try {
      const remote = await this.run("git remote get-url origin", ROOT, 30_000, opts?.signal);
      const originUrl = (remote.result ?? "").trim();
      const m = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(
        originUrl,
      );
      if (remote.exitCode !== 0 || !m) {
        return toolError(
          "invalid_input",
          "Workspace ini tidak terhubung ke repositori github.com, jadi tidak ada tujuan push.",
        );
      }
      let branch = input.branch;
      if (!branch) {
        const head = await this.run("git rev-parse --abbrev-ref HEAD", ROOT, 30_000, opts?.signal);
        branch = (head.result ?? "").trim();
        if (head.exitCode !== 0 || !branch || branch === "HEAD") {
          return toolError("invalid_input", "Tidak ada branch aktif. Sebutkan branch tujuan.");
        }
      }
      if (previousMode === "restricted") await this.setNetwork("open");
      // Token travels in an env var and an HTTP header for this one command. It is never written to .git/config.
      const auth = Buffer.from(`x-access-token:${input.token}`).toString("base64");
      const res = await raceAbort(
        this.sandbox.process.executeCommand(
          `git -c "http.extraHeader=Authorization: Basic $KATAKU_GH_AUTH" push origin ${shellQuote(`HEAD:refs/heads/${branch}`)}`,
          ROOT,
          { KATAKU_GH_AUTH: auth },
          120,
        ),
        opts?.signal,
      );
      const out = sanitizeOutput(res.result ?? "");
      if (res.exitCode !== 0) {
        return {
          ...toolError("backend_error", out.text || `git push exited with code ${res.exitCode}.`),
          exitCode: res.exitCode,
          durationMs: Date.now() - started,
        };
      }
      const [, owner, repo] = m;
      return {
        ok: true,
        stdout: out.text,
        exitCode: 0,
        durationMs: Date.now() - started,
        data: {
          repository: `${owner}/${repo}`,
          branch,
          pullRequestUrl: `https://github.com/${owner}/${repo}/pull/new/${branch}`,
        },
      };
    } catch (err) {
      return errorFrom(err);
    } finally {
      if (previousMode === "restricted") {
        await this.setNetwork("restricted").catch(() => {
          this.networkMode = "open";
          this.networkWarning = "Network could not be re-restricted after push.";
        });
      }
    }
  }

  async start(): Promise<void> {
    await this.sandbox.start(60);
  }

  async stop(): Promise<void> {
    await this.sandbox.stop(60);
  }

  async destroy(): Promise<void> {
    await this.sandbox.delete(60);
  }
}

function isNotFound(err: unknown): boolean {
  if (err instanceof DaytonaNotFoundError) return true;
  return (
    err instanceof DaytonaError &&
    (err.statusCode === 404 ||
      String((err as { errorCode?: string }).errorCode) === "FILE_NOT_FOUND")
  );
}
