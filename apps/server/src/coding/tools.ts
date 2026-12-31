import type { ZodType } from "zod";
import type { ToolDef } from "../llm";
import { classifyCommand } from "./policy";
import {
  applyPatchSchema,
  commandRunSchema,
  fileListSchema,
  fileReadSchema,
  fileSearchSchema,
  gitCommitSchema,
  gitPushSchema,
  workspaceCreateSchema,
} from "./schemas";
import type { CodingWorkspace, CredentialsProvider, ErrorCode, ToolExecutionResult } from "./types";
import { errorFrom, redactSecrets, toolError } from "./workspace";

export interface CodingContext {
  live?: import("./types").RunOptions;
  orgId: string;
  agentId: string;
  userId: string;
  conversationId: string;
}

export interface CodingToolEvent {
  tool: string;
  status: "started" | "finished" | "failed" | "approval_requested";
  orgId: string;
  agentId: string;
  userId: string;
  conversationId: string;
  workspaceId?: string;
  input: unknown;
  durationMs?: number;
  exitCode?: number;
  errorCode?: ErrorCode;
  outputChars?: number;
  at: string;
}

export interface CodingLimits {
  maxCommandsPerWorkspace: number;
  maxToolCallsPerWorkspace: number;
  maxWorkspacesPerOrg: number;
  workspaceTtlMs: number;
}

export const DEFAULT_LIMITS: CodingLimits = {
  maxCommandsPerWorkspace: 50,
  maxToolCallsPerWorkspace: 300,
  maxWorkspacesPerOrg: 3,
  workspaceTtlMs: 2 * 60 * 60_000,
};

export type WorkspaceFactory = (
  ctx: CodingContext,
  input: { repositoryUrl?: string; branch?: string },
) => Promise<CodingWorkspace>;

/** Reconnects to a workspace that outlived this process (e.g. after a restart). */
export type WorkspaceAttacher = (
  ctx: CodingContext,
  workspaceId: string,
) => Promise<CodingWorkspace>;

interface Entry {
  ws: CodingWorkspace;
  orgId: string;
  createdAt: number;
  stopped: boolean;
  commands: number;
  toolCalls: number;
  controller: AbortController;
}

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

export const CODING_TOOLS: ToolDef[] = [
  {
    name: "workspace_create",
    description:
      "Create an isolated coding workspace (sandbox) for this conversation. Optionally clone a repository: any public HTTPS URL, or a private github.com repository the user has connected (access is added by the server, never ask for a token). Call this before any other coding tool.",
    parameters: obj({
      repositoryUrl: { type: "string", description: "HTTPS git URL without credentials." },
      branch: { type: "string" },
    }),
  },
  {
    name: "workspace_open",
    description: "Check the current workspace and restart it if it was stopped.",
    parameters: obj({}),
  },
  {
    name: "file_list",
    description: "List files and folders in a workspace directory.",
    parameters: obj({
      path: { type: "string", description: "Relative to workspace root. Default '.'" },
    }),
  },
  {
    name: "file_read",
    description: "Read a file with line numbers. Use startLine/endLine for large files.",
    parameters: obj(
      {
        path: { type: "string" },
        startLine: { type: "integer", minimum: 1 },
        endLine: { type: "integer", minimum: 1 },
      },
      ["path"],
    ),
  },
  {
    name: "file_search",
    description: "Search for literal text across workspace files. Returns path, line and text.",
    parameters: obj(
      {
        query: { type: "string" },
        path: { type: "string" },
        maxResults: { type: "integer", minimum: 1, maximum: 200 },
      },
      ["query"],
    ),
  },
  {
    name: "apply_patch",
    description:
    "Apply edits atomically. Supply only ops (1-50 items). Repeat type and path inside every item, never at the top level. write requires content, replace requires oldText (exactly one match) and newText, delete requires only type and path.",
    parameters: obj(
      {
        ops: {
          type: "array",
          items: {
            type: "object",
            properties: {
              type: { type: "string", enum: ["write", "replace", "delete"] },
              path: { type: "string" },
              content: { type: "string" },
              oldText: { type: "string" },
              newText: { type: "string" },
            },
            required: ["type", "path"],
          },
        },
      },
      ["ops"],
    ),
  },
  {
    name: "command_run",
    description:
      "Run one allowed command (tests, typecheck, lint, build, git status/diff/log, read-only utilities). No shell operators. Installs, commits and pushes are not run and need user approval.",
    parameters: obj(
      {
        command: { type: "string" },
        cwd: { type: "string" },
        timeoutMs: { type: "integer", minimum: 1000, maximum: 600000 },
      },
      ["command"],
    ),
  },
  { name: "git_status", description: "Show changed files in the workspace.", parameters: obj({}) },
  {
    name: "git_diff",
    description: "Show the full diff of changes in the workspace.",
    parameters: obj({}),
  },
  {
    name: "git_commit",
    description:
      "Stage all changes and create a local commit with the given message. Local only, nothing is sent to GitHub. Run git_diff first and write a message that matches the diff.",
    parameters: obj({ message: { type: "string", maxLength: 500 } }, ["message"]),
  },
  {
    name: "git_push",
    description:
      "Push the current commit to the GitHub repository this workspace was cloned from. Requires user approval. Push to a new feature branch (for example kataku/fix-login), never to main or master. Needs the user's GitHub to be connected.",
    parameters: obj({
      branch: {
        type: "string",
        description: "Remote branch to push to. Defaults to the current branch.",
      },
    }),
  },
  {
    name: "workspace_stop",
    description:
      "Cancel running commands and stop the workspace. It can be restarted with workspace_open.",
    parameters: obj({}),
  },
  {
    name: "workspace_destroy",
    description: "Permanently delete the workspace and everything in it.",
    parameters: obj({}),
  },
];

const TOOL_NAMES = new Set(CODING_TOOLS.map((t) => t.name));

/** Text shown to the user on an approval card. Must say what will really happen. */
export function describeApproval(name: string, args: unknown): string {
  const record = (args && typeof args === "object" ? args : {}) as Record<string, unknown>;
  if (name === "git_push") {
    const branch = record.branch;
    return `git push origin HEAD:${typeof branch === "string" && branch ? branch : "(branch aktif)"}`;
  }
  if (name === "command_run") {
    const command =
      typeof record.command === "string" && record.command.trim()
        ? record.command.trim()
        : "perintah";
    const cwd =
      typeof record.cwd === "string" && record.cwd.trim() && record.cwd !== "."
        ? ` (di ${record.cwd.trim()})`
        : "";
    return `${command}${cwd}`;
  }
  if (name === "apply_patch") {
    const ops = Array.isArray(record.ops) ? record.ops : [];
    const paths = ops
      .map((op) =>
        op && typeof op === "object" ? String((op as Record<string, unknown>).path ?? "") : "",
      )
      .filter(Boolean);
    if (!paths.length) return "Ubah file di workspace";
    const shown = paths.slice(0, 3).join(", ");
    return paths.length > 3
      ? `Ubah file: ${shown}, +${paths.length - 3} file`
      : `Ubah file: ${shown}`;
  }
  if (name === "git_commit") {
    const message =
      typeof record.message === "string" && record.message.trim()
        ? record.message.trim().slice(0, 120)
        : "";
    return message ? `git commit: ${message}` : "git commit";
  }
  return name;
}

export class CodingToolRuntime {
  private entries = new Map<string, Entry>();
  private creating = new Set<string>();

  constructor(
    private readonly factory: WorkspaceFactory,
    private readonly limits: CodingLimits = DEFAULT_LIMITS,
    private readonly onEvent: (e: CodingToolEvent) => void = () => undefined,
    private readonly credentials?: CredentialsProvider,
    private readonly attacher?: WorkspaceAttacher,
  ) {}

  isCodingTool(name: string): boolean {
    return TOOL_NAMES.has(name);
  }

  get tools(): ToolDef[] {
    return CODING_TOOLS;
  }

  private key(ctx: CodingContext): string {
    return `${ctx.orgId}:${ctx.conversationId}`;
  }

  activeCount(orgId?: string): number {
    return [...this.entries.values()].filter((e) => orgId === undefined || e.orgId === orgId)
      .length;
  }

  hasWorkspace(ctx: CodingContext): boolean {
    return this.entries.has(this.key(ctx));
  }

  /** Rehydrate an authorized stored workspace without creating or executing anything. */
  async restoreWorkspace(ctx: CodingContext, workspaceId: string): Promise<boolean> {
    const key = this.key(ctx);
    const current = this.entries.get(key);
    if (current) return current.orgId === ctx.orgId && current.ws.id === workspaceId;
    if (!this.attacher) return false;
    try {
      const ws = await this.attacher(ctx, workspaceId);
      if (ws.id !== workspaceId) return false;
      this.entries.set(key, { ws, orgId: ctx.orgId, createdAt: Date.now(), stopped: false,
        commands: 0, toolCalls: 0, controller: new AbortController() });
      return true;
    } catch { return false; }
  }

  async readWorkspace(name: string, args: unknown, ctx: CodingContext, signal?: AbortSignal): Promise<string> {
    if (!new Set(["file_list", "file_read", "file_search", "git_status", "git_diff"]).has(name)) {
      return JSON.stringify(toolError("invalid_input", "Tool ini tidak tersedia di mode Plan."));
    }
    try {
      return JSON.stringify(await this.dispatch(name, args, ctx, signal));
    } catch (error) {
      return JSON.stringify(errorFrom(error));
    }
  }

  async sweepExpired(now = Date.now()): Promise<number> {
    let n = 0;
    for (const [k, e] of [...this.entries]) {
      if (now - e.createdAt < this.limits.workspaceTtlMs) continue;
      this.entries.delete(k);
      e.controller.abort();
      await e.ws.destroy().catch(() => undefined);
      n++;
    }
    return n;
  }

  async releaseConversation(ctx: CodingContext): Promise<void> {
    const k = this.key(ctx);
    const e = this.entries.get(k);
    if (!e) return;
    this.entries.delete(k);
    e.controller.abort();
    await e.ws.destroy().catch(() => undefined);
  }

  async run(
    name: string,
    rawArgs: unknown,
    ctx: CodingContext,
    signal?: AbortSignal,
  ): Promise<string> {
    const started = Date.now();
    await this.sweepExpired();
    const entry = this.entries.get(this.key(ctx));
    const base = { tool: name, ...ctx, input: redactInput(rawArgs), at: new Date().toISOString() };
    const emit = (e: Partial<CodingToolEvent> & Pick<CodingToolEvent, "status">) =>
      this.onEvent({ ...base, ...(entry ? { workspaceId: entry.ws.id } : {}), ...e });
    emit({ status: "started" });

    let result: ToolExecutionResult;
    try {
      result = await this.dispatch(name, rawArgs ?? {}, ctx, signal);
    } catch (err) {
      result = errorFrom(err);
    }
    const out = JSON.stringify(result);
    const ws = this.entries.get(this.key(ctx))?.ws;
    const code = result.error?.code;
    emit({
      status:
        code === "approval_required" ? "approval_requested" : result.ok ? "finished" : "failed",
      ...(ws ? { workspaceId: ws.id } : {}),
      durationMs: result.durationMs ?? Date.now() - started,
      ...(result.exitCode !== undefined ? { exitCode: result.exitCode } : {}),
      ...(code ? { errorCode: code } : {}),
      outputChars: out.length,
    });
    return out;
  }

  async runApproved(
    name: string,
    rawArgs: unknown,
    ctx: CodingContext,
    signal?: AbortSignal,
    workspaceId?: string | null,
  ): Promise<string> {
    const started = Date.now();
    let entry = this.entries.get(this.key(ctx));
    if (!entry && workspaceId && this.attacher) {
      // The approval can be decided after a restart or TTL sweep dropped the in-memory entry.
      // The sandbox id was saved with the approval, so reconnect instead of failing.
      try {
        const ws = await this.attacher(ctx, workspaceId);
        entry = {
          ws,
          orgId: ctx.orgId,
          createdAt: Date.now(),
          stopped: false,
          commands: 0,
          toolCalls: 0,
          controller: new AbortController(),
        };
        this.entries.set(this.key(ctx), entry);
      } catch {
        entry = undefined;
      }
    }
    if (!entry || (workspaceId && workspaceId !== entry.ws.id))
      return JSON.stringify(
        toolError(
          "no_workspace",
          "Workspace sudah tidak aktif (kedaluwarsa atau server dimulai ulang), jadi perintah tidak dijalankan. Minta agen membuat workspace baru dengan workspace_create, lalu ajukan perintahnya lagi.",
        ),
      );
    let result: ToolExecutionResult;
    try {
      result = await this.dispatch(name, rawArgs ?? {}, ctx, signal, true);
    } catch (err) {
      result = errorFrom(err);
    }
    this.onEvent({
      tool: name,
      ...ctx,
      input: redactInput(rawArgs),
      status: result.ok ? "finished" : "failed",
      workspaceId: entry.ws.id,
      durationMs: result.durationMs ?? Date.now() - started,
      ...(result.exitCode !== undefined ? { exitCode: result.exitCode } : {}),
      ...(result.error?.code ? { errorCode: result.error.code } : {}),
      outputChars: JSON.stringify(result).length,
      at: new Date().toISOString(),
    });
    return JSON.stringify(result);
  }

  private parse<T>(
    schema: ZodType<T>,
    args: unknown,
  ): { ok: true; value: T } | { ok: false; res: ToolExecutionResult } {
    const parsed = schema.safeParse(args);
    if (parsed.success) return { ok: true, value: parsed.data };
    const msg = parsed.error.issues
      .map((i) => `${i.path.join(".") || "input"}: ${i.message}`)
      .join("; ");
    return { ok: false, res: toolError("invalid_input", msg) };
  }

  private async dispatch(
    name: string,
    args: unknown,
    ctx: CodingContext,
    extSignal?: AbortSignal,
    approved = false,
  ): Promise<ToolExecutionResult> {
    if (name === "workspace_create") return this.create(args, ctx);

    const entry = this.entries.get(this.key(ctx));
    if (!entry)
      return toolError(
        "no_workspace",
        "No workspace for this conversation. Call workspace_create first.",
      );

    if (name === "workspace_destroy") {
      await this.releaseConversation(ctx);
      return { ok: true, data: { destroyed: true } };
    }
    if (name === "workspace_stop") {
      entry.controller.abort();
      await entry.ws.stop();
      entry.stopped = true;
      return { ok: true, data: { stopped: true } };
    }
    if (name === "workspace_open") {
      const restarted = entry.stopped;
      if (restarted) {
        await entry.ws.start?.();
        entry.stopped = false;
        entry.controller = new AbortController();
      }
      return { ok: true, data: { id: entry.ws.id, rootPath: entry.ws.rootPath, restarted } };
    }
    if (entry.stopped)
      return toolError("no_workspace", "Workspace is stopped. Call workspace_open to restart it.");

    entry.toolCalls++;
    if (entry.toolCalls > this.limits.maxToolCallsPerWorkspace) {
      return toolError(
        "command_denied",
        `Tool call limit (${this.limits.maxToolCallsPerWorkspace}) reached for this workspace.`,
      );
    }
    const signal = extSignal
      ? AbortSignal.any([entry.controller.signal, extSignal])
      : entry.controller.signal;
    const opts = { ...ctx.live, signal };

    switch (name) {
      case "file_list": {
        const p = this.parse(fileListSchema, args);
        return p.ok ? entry.ws.list(p.value, opts) : p.res;
      }
      case "file_read": {
        const p = this.parse(fileReadSchema, args);
        return p.ok ? entry.ws.readFile(p.value, opts) : p.res;
      }
      case "file_search": {
        const p = this.parse(fileSearchSchema, args);
        return p.ok ? entry.ws.search(p.value, opts) : p.res;
      }
      case "apply_patch": {
        const p = this.parse(applyPatchSchema, args);
        if (!p.ok) return p.res;
        if (!approved && entry.ws.propose && ctx.live?.patchResult)
          ctx.live.patchResult(await entry.ws.propose(p.value, opts));
        if (!approved)
          return {
            ...toolError(
              "approval_required",
              "Perubahan file membutuhkan persetujuan pengguna sebelum diterapkan.",
            ),
            data: { workspaceId: entry.ws.id },
          };
        return entry.ws.applyPatch(p.value, opts);
      }
      case "git_commit": {
        const p = this.parse(gitCommitSchema, args);
        if (!p.ok) return p.res;
        if (!entry.ws.commit) return toolError("invalid_input", "This workspace cannot commit.");
        return entry.ws.commit(p.value, opts);
      }
      case "git_push": {
        const p = this.parse(gitPushSchema, args);
        if (!p.ok) return p.res;
        if (!approved)
          return {
            ...toolError(
              "approval_required",
              "Push ke GitHub membutuhkan persetujuan pengguna. Belum ada yang dikirim.",
            ),
            data: { workspaceId: entry.ws.id },
          };
        if (!entry.ws.push) return toolError("invalid_input", "This workspace cannot push.");
        const creds = await this.credentials?.(ctx.userId);
        if (!creds)
          return toolError(
            "github_not_connected",
            "GitHub belum terhubung atau sudah kedaluwarsa. Minta pengguna menghubungkan GitHub dari menu +, lalu coba lagi.",
          );
        return entry.ws.push(
          { ...(p.value.branch ? { branch: p.value.branch } : {}), token: creds.token },
          opts,
        );
      }
      case "git_status":
        return entry.ws.status(opts);
      case "git_diff":
        return entry.ws.diff(opts);
      case "command_run": {
        const p = this.parse(commandRunSchema, args);
        if (!p.ok) return p.res;
        const verdict = classifyCommand(p.value.command);
        if (verdict.kind === "deny") return toolError("command_denied", verdict.reason);
        if (verdict.kind === "approval" && !approved) {
          return {
            ...toolError(
              "approval_required",
              `${verdict.reason} The command was NOT run. Ask the user to approve it.`,
            ),
            data: { workspaceId: entry.ws.id },
          };
        }
        if (entry.commands >= this.limits.maxCommandsPerWorkspace) {
          return toolError(
            "command_denied",
            `Command limit (${this.limits.maxCommandsPerWorkspace}) reached for this workspace.`,
          );
        }
        entry.commands++;
        return entry.ws.exec(p.value, opts);
      }
      default:
        return toolError("invalid_input", `Unknown coding tool: ${name}`);
    }
  }

  private async create(args: unknown, ctx: CodingContext): Promise<ToolExecutionResult> {
    const p = this.parse(workspaceCreateSchema, args);
    if (!p.ok) return p.res;
    const k = this.key(ctx);
    const existing = this.entries.get(k);
    if (existing) {
      return {
        ok: true,
        data: { id: existing.ws.id, rootPath: existing.ws.rootPath, reused: true },
      };
    }
    if (this.creating.has(k))
      return toolError("already_exists", "Workspace creation already in progress.");
    if (this.activeCount(ctx.orgId) >= this.limits.maxWorkspacesPerOrg) {
      return toolError(
        "command_denied",
        `Workspace quota (${this.limits.maxWorkspacesPerOrg}) reached for this organization.`,
      );
    }
    this.creating.add(k);
    try {
      const ws = await this.factory(ctx, {
        ...(p.value.repositoryUrl ? { repositoryUrl: p.value.repositoryUrl } : {}),
        ...(p.value.branch ? { branch: p.value.branch } : {}),
      });
      this.entries.set(k, {
        ws,
        orgId: ctx.orgId,
        createdAt: Date.now(),
        stopped: false,
        commands: 0,
        toolCalls: 0,
        controller: new AbortController(),
      });
      return { ok: true, data: { id: ws.id, rootPath: ws.rootPath, reused: false } };
    } finally {
      this.creating.delete(k);
    }
  }
}

function redactInput(args: unknown): unknown {
  if (args && typeof args === "object" && "ops" in args && Array.isArray(args.ops))
    return { ops: args.ops.map((op) => ({ path: op?.path, type: op?.type })) };
  try {
    const s = redactSecrets(JSON.stringify(args ?? {}));
    return s.length > 2000 ? `${s.slice(0, 2000)}â€¦` : JSON.parse(s);
  } catch {
    return "[unserializable]";
  }
}
