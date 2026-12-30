import { planPatch, sliceLines } from "../patch";
import { describeChanges } from "../changes";
import type {
  ApplyPatchInput,
  CodingWorkspace,
  ExecInput,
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
  toolError,
} from "../workspace";

export type MemoryExecHandler = (
  command: string,
  ctx: { cwd: string; files: ReadonlyMap<string, string> },
) => Promise<{ stdout?: string; stderr?: string; exitCode: number }>;

/** In-memory workspace used by tests and local development. No process or network access. */
export class MemoryWorkspace implements CodingWorkspace {
  readonly rootPath = "/workspace";
  readonly executed: string[] = [];
  destroyed = false;
  stopped = false;
  private files = new Map<string, string>();
  private baseline = new Map<string, string>();

  constructor(
    readonly id: string,
    initial: Record<string, string> = {},
    private readonly handler: MemoryExecHandler = async () => ({ exitCode: 0, stdout: "" }),
  ) {
    for (const [p, c] of Object.entries(initial)) {
      const abs = resolveWorkspacePath(this.rootPath, p);
      this.files.set(abs, c);
      this.baseline.set(abs, c);
    }
  }

  snapshot(): Record<string, string> {
    return Object.fromEntries(
      [...this.files].map(([p, c]) => [relativeToRoot(this.rootPath, p), c]),
    );
  }

  async list(input: ListFilesInput): Promise<ToolExecutionResult> {
    try {
      const dir = resolveWorkspacePath(this.rootPath, input.path);
      const prefix = dir === this.rootPath ? `${this.rootPath}/` : `${dir}/`;
      const entries = new Map<string, { name: string; isDir: boolean; size?: number }>();
      for (const [p, c] of this.files) {
        if (!p.startsWith(prefix)) continue;
        const rest = p.slice(prefix.length);
        const [head, ...tail] = rest.split("/");
        if (!head) continue;
        if (tail.length) entries.set(head, { name: head, isDir: true });
        else entries.set(head, { name: head, isDir: false, size: c.length });
      }
      if (!entries.size && dir !== this.rootPath)
        return toolError("not_found", `Directory not found: ${input.path}`);
      return { ok: true, data: [...entries.values()].sort((a, b) => a.name.localeCompare(b.name)) };
    } catch (err) {
      return errorFrom(err);
    }
  }

  async readFile(input: ReadFileInput): Promise<ToolExecutionResult> {
    try {
      const abs = resolveWorkspacePath(this.rootPath, input.path);
      const content = this.files.get(abs);
      if (content === undefined) return toolError("not_found", `File not found: ${input.path}`);
      const { text, totalLines } = sliceLines(content, input.startLine, input.endLine);
      const out = sanitizeOutput(text);
      return { ok: true, stdout: out.text, truncated: out.truncated, data: { totalLines } };
    } catch (err) {
      return errorFrom(err);
    }
  }

  async search(input: SearchFilesInput): Promise<ToolExecutionResult> {
    try {
      const dir = resolveWorkspacePath(this.rootPath, input.path ?? ".");
      const max = input.maxResults ?? 50;
      const matches: SearchMatch[] = [];
      for (const [p, c] of this.files) {
        if (p !== dir && !p.startsWith(`${dir}/`)) continue;
        for (const [i, line] of c.split("\n").entries()) {
          if (line.includes(input.query))
            matches.push({
              path: relativeToRoot(this.rootPath, p),
              line: i + 1,
              text: line.slice(0, 300),
            });
          if (matches.length >= max) break;
        }
        if (matches.length >= max) break;
      }
      return { ok: true, data: matches, truncated: matches.length >= max };
    } catch (err) {
      return errorFrom(err);
    }
  }

  private async preparePatch(input: ApplyPatchInput) {
    const plan = await planPatch(this.rootPath, input.ops, async (abs) => this.files.get(abs) ?? null);
    const files = plan.map((change) => ({ path: change.rel,
      before: this.files.get(change.abs) ?? null, after: change.content ?? null }));
    return { plan, files, proposal: describeChanges(files) };
  }

  async propose(input: ApplyPatchInput) {
    return (await this.preparePatch(input)).proposal;
  }

  async applyPatch(input: ApplyPatchInput, opts?: RunOptions): Promise<ToolExecutionResult> {
    try {
      const { plan, files, proposal } = await this.preparePatch(input);
      if (opts?.patchResult && opts.baseVersion !== proposal.version) {
        opts.patchResult(proposal, true);
        return toolError("patch_conflict", "File berubah. Periksa diff terbaru dan setujui kembali.");
      }
      for (const c of plan) {
        if (c.action === "delete") this.files.delete(c.abs);
        else this.files.set(c.abs, c.content ?? "");
      }
      opts?.patchResult?.(proposal);
      opts?.appliedFiles?.(files);
      return {
        ok: true,
        data: plan.map((c) => ({ path: c.rel, action: c.action, created: c.created })),
      };
    } catch (err) {
      return errorFrom(err);
    }
  }

  async exec(input: ExecInput, opts?: RunOptions): Promise<ToolExecutionResult> {
    const started = Date.now();
    try {
      const cwd = resolveWorkspacePath(this.rootPath, input.cwd ?? ".");
      this.executed.push(input.command);
      const timeout = clampTimeout(input.timeoutMs);
      const run = this.handler(input.command, { cwd, files: this.files });
      const timer = new Promise<never>((_, reject) => {
        const t = setTimeout(() => reject(new Error("__timeout__")), timeout);
        run.finally(() => clearTimeout(t)).catch(() => undefined);
      });
      const res = await raceAbort(Promise.race([run, timer]), opts?.signal);
      const out = sanitizeOutput(res.stdout ?? "");
      const err = sanitizeOutput(res.stderr ?? "");
      return {
        ok: res.exitCode === 0,
        stdout: out.text,
        stderr: err.text,
        exitCode: res.exitCode,
        durationMs: Date.now() - started,
        truncated: out.truncated || err.truncated,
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
      if (err instanceof Error && err.message === "__timeout__") {
        return {
          ...toolError("timeout", `Command timed out after ${clampTimeout(input.timeoutMs)}ms.`),
          durationMs: Date.now() - started,
        };
      }
      return errorFrom(err);
    }
  }

  private changed(): { path: string; kind: "added" | "modified" | "deleted" }[] {
    const out: { path: string; kind: "added" | "modified" | "deleted" }[] = [];
    for (const [p, c] of this.files) {
      const base = this.baseline.get(p);
      if (base === undefined) out.push({ path: relativeToRoot(this.rootPath, p), kind: "added" });
      else if (base !== c) out.push({ path: relativeToRoot(this.rootPath, p), kind: "modified" });
    }
    for (const p of this.baseline.keys()) {
      if (!this.files.has(p)) out.push({ path: relativeToRoot(this.rootPath, p), kind: "deleted" });
    }
    return out.sort((a, b) => a.path.localeCompare(b.path));
  }

  async status(): Promise<ToolExecutionResult> {
    const changed = this.changed();
    return {
      ok: true,
      stdout: changed.map((c) => `${c.kind}\t${c.path}`).join("\n"),
      data: { changedFiles: changed.map((c) => c.path) },
    };
  }

  async diff(): Promise<ToolExecutionResult> {
    const parts: string[] = [];
    for (const c of this.changed()) {
      const abs = `${this.rootPath}/${c.path}`;
      const before = this.baseline.get(abs)?.split("\n") ?? [];
      const after = this.files.get(abs)?.split("\n") ?? [];
      parts.push(
        `--- a/${c.path}\n+++ b/${c.path}\n${before.map((l) => `-${l}`).join("\n")}\n${after.map((l) => `+${l}`).join("\n")}`,
      );
    }
    const out = sanitizeOutput(parts.join("\n"));
    return { ok: true, stdout: out.text, truncated: out.truncated };
  }

  async start(): Promise<void> {
    this.stopped = false;
  }

  async stop(): Promise<void> {
    this.stopped = true;
  }

  async destroy(): Promise<void> {
    this.destroyed = true;
    this.files.clear();
  }
}
