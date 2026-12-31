/** Turns raw tool calls and results into the structured, secret-free data the chat UI renders. */
import type { CommitFile, CommitInfo, Plan, PlanStatus, SourceLink, Todo } from "@kataku/shared-types";
import { fileURLToPath } from "node:url";
import { stripTerminalControls } from "../terminal";
import { redactSecrets } from "./workspace";

const SECRET_PATTERNS: RegExp[] = [
  /\btvly-[\w-]{16,}/g,
  /gh[pousr]_[A-Za-z0-9_]{20,}/g,
  /github_pat_[A-Za-z0-9_]{20,}/g,
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /(authorization\s*:\s*)(?:bearer|basic)\s+\S+/gi,
  /((?:api[_-]?key|token|password|secret)\s*[:=]\s*)\S+/gi,
];

export function redactRunText(value: string): string {
  let out = stripTerminalControls(value);
  for (const pattern of SECRET_PATTERNS) out = out.replace(pattern, "$1[disembunyikan]");
  return out;
}

/** Stronger pass for anything persisted or shown: tool secrets and credentials inside URLs. */
export function redact(value: string): string {
  return redactSecrets(redactRunText(value)).replace(
    /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/:@]+:[^\s/@]+@/gi,
    "$1[disembunyikan]@",
  );
}

export function clipText(value: string, max = 4000): string {
  const text = redact(value);
  return text.length > max ? `${text.slice(0, max)}\n[dipotong]` : text;
}

const SENSITIVE_KEY = /token|secret|password|passwd|api[_-]?key|authorization|credential|cookie/i;

function scrub(value: unknown, key: string, depth: number): unknown {
  if (SENSITIVE_KEY.test(key)) return "[disembunyikan]";
  if (typeof value === "string") return clipText(value, 600);
  if (value === null || typeof value !== "object") return value;
  if (depth > 3) return "[dipotong]";
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => scrub(item, key, depth + 1));
  return Object.fromEntries(
    Object.entries(value)
      .slice(0, 30)
      .map(([name, item]) => [name, scrub(item, name, depth + 1)]),
  );
}

/** Arguments safe to store: no secrets and no file bodies. */
export function redactArgs(name: string, raw: unknown): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const args = raw as Record<string, unknown>;
  if (name === "apply_patch") {
    const ops = Array.isArray(args.ops) ? args.ops : [];
    return { ops: ops.slice(0, 50).map((op: any) => ({ type: op?.type, path: op?.path })) };
  }
  const copy: Record<string, unknown> = { ...args };
  if (typeof copy.content === "string" && (name === "save_document" || name === "save_output_file")) {
    copy.content = `[${copy.content.length} karakter]`;
  }
  const clean = scrub(copy, "", 0) as Record<string, unknown>;
  return Object.keys(clean).length ? clean : undefined;
}

function webUrl(raw: string): string | undefined {
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    if (url.username || url.password) return undefined;
    return url.toString();
  } catch {
    return undefined;
  }
}

/** Pages a tool really returned, read from the formats produced in default-tools.ts. */
// A saved viewport is new evidence once per source. Repeated captures have
// different IDs and timestamps but must not defeat the research stall limit.
export function browserProgressKey(output: string) {
  const prefix = "Screenshot tersimpan: ";
  if (output.startsWith(prefix)) {
    try {
      const shot = JSON.parse(output.slice(prefix.length));
      const url = typeof shot.pageUrl === "string" && webUrl(shot.pageUrl);
      if (url && typeof shot.id === "string" && shot.id) return "capture:" + url;
    } catch {
      return undefined;
    }
  }
  return output.match(/^Content-Hash: ([a-f0-9]{64})$/m)?.[1];
}

export function parseSources(name: string, output: string): SourceLink[] {
  const found: SourceLink[] = [];
  const pattern =
    name === "web_search"
      ? /^\d+\. (.+)\n(https?:\/\/\S+)/gm
      : name === "computer_use"
        ? /^Halaman: (.+)\nURL: (https?:\/\/\S+)/g
        : null;
  if (!pattern) return found;
  for (const match of output.matchAll(pattern)) {
    const url = webUrl(match[2]!);
    if (url && !found.some((item) => item.url === url)) {
      found.push({ url, title: clipText(match[1]!, 200) });
    }
  }
  return found;
}

/** Built-in tools report failure as prose; match the fixed messages so the UI does not say done. */
export function builtinFailed(name: string, output: string): boolean {
  if (name === "web_search") return /^Pencarian web (gagal|tidak mengembalikan)/.test(output);
  if (name === "computer_use") return /^computer_use (gagal|hanya|saat ini|tidak|membuka halaman, tetapi)/.test(output);
  if (name === "delegate_to_agent") return !output.startsWith("[Hasil dari ");
  if (name === "install_skill") return output.startsWith("Skill tidak dipasang");
  if (name === "run_shell_command") return !output.startsWith("Perintah menunggu persetujuan");
  if (name === "programmatic_tool_calling") return true;
  return output === `Tool ${name} belum tersedia.`;
}

const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));

export function errorStack(error: unknown): string | undefined {
  if (!(error instanceof Error) || !error.stack) return undefined;
  const lines = error.stack.split(ROOT).join("").split("\n", 30);
  const frames = lines.map((line) =>
    /^\s+at /.test(line) ? line.replaceAll("\\", "/") : line,
  );
  return clipText(frames.join("\n"), 4000);
}

const planStatuses = new Set<PlanStatus>(["pending", "in_progress", "completed"]);
const planStatus = (value: unknown): PlanStatus =>
  planStatuses.has(value as PlanStatus) ? (value as PlanStatus) : "pending";
const line = (value: unknown) => (typeof value === "string" ? clipText(value.trim(), 200) : "");

export function planFromArgs(args: Record<string, unknown>): Plan | undefined {
  const steps = (Array.isArray(args.steps) ? args.steps : [])
    .slice(0, 30)
    .map((step: any) => ({ title: line(step?.title), status: planStatus(step?.status) }))
    .filter((step) => step.title);
  if (!steps.length) return undefined;
  return { title: line(args.title) || "Rencana", steps };
}

export function todosFromArgs(args: Record<string, unknown>): Todo[] | undefined {
  if (!Array.isArray(args.todos)) return undefined;
  return args.todos
    .slice(0, 50)
    .map((todo: any) => ({ content: line(todo?.content), status: planStatus(todo?.status) }))
    .filter((todo) => todo.content);
}

const fileStatus: Record<string, CommitFile["status"]> = {
  A: "added",
  M: "modified",
  D: "deleted",
  R: "renamed",
  T: "modified",
};

/**
 * Parses `git show --no-renames --format=%H%x1f%h%x1f%an%x1f%aI%x1f%s --numstat`, a `----` line,
 * then `git show --no-renames --format= --name-status`.
 */
export function parseGitShow(output: string): CommitInfo | undefined {
  const [numstat = "", names = ""] = output.split(/^----$/m);
  const lines = numstat.split("\n").filter(Boolean);
  const [hash, shortHash, author, date, ...message] = (lines.shift() ?? "").split("\x1f");
  if (!hash || !/^[0-9a-f]{7,64}$/i.test(hash) || !shortHash || !author || !date) return undefined;
  const statuses = new Map<string, CommitFile["status"]>();
  for (const entry of names.split("\n")) {
    const [code, path] = entry.split("\t");
    if (code && path) statuses.set(path, fileStatus[code[0]!] ?? "modified");
  }
  const files: CommitFile[] = [];
  for (const entry of lines) {
    const [added, removed, path] = entry.split("\t");
    if (!path) continue;
    files.push({
      path,
      status: statuses.get(path) ?? "modified",
      // Binary files report "-" instead of a count.
      ...(added !== "-" ? { added: Number(added) } : {}),
      ...(removed !== "-" ? { removed: Number(removed) } : {}),
    });
  }
  return { hash, shortHash, author, date, message: message.join("\x1f"), files };
}

/** Commit details from a successful git_commit result. */
export function commitFromOutput(name: string, output: string): CommitInfo | undefined {
  if (name !== "git_commit") return undefined;
  try {
    const commit = JSON.parse(output)?.data?.commit as CommitInfo | undefined;
    if (!commit?.hash) return undefined;
    return { ...commit, message: clipText(commit.message, 500), author: clipText(commit.author, 120) };
  } catch {
    return undefined;
  }
}
