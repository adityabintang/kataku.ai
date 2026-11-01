import { stripTerminalControls } from "../terminal";
import type { ToolError, ToolExecutionResult } from "./types";

export const MAX_OUTPUT_CHARS = 20_000;
export const DEFAULT_TIMEOUT_MS = 60_000;
export const MAX_TIMEOUT_MS = 10 * 60_000;

export class WorkspaceError extends Error {
  constructor(
    readonly code: ToolError["code"],
    message: string,
  ) {
    super(message);
  }
}

/** Resolves a user-supplied path to an absolute POSIX path under `root`, or throws. */
export function resolveWorkspacePath(root: string, input: string): string {
  const raw = (input ?? "").trim() || ".";
  if (raw.includes("\0"))
    throw new WorkspaceError("path_outside_workspace", "Path contains a null byte.");
  if (/^[a-zA-Z]:[\\/]/.test(raw) || raw.startsWith("\\\\")) {
    throw new WorkspaceError("path_outside_workspace", `Path is outside the workspace: ${input}`);
  }
  const cleanRoot = root.replace(/\/+$/, "");
  const full = raw.startsWith("/") ? raw : `${cleanRoot}/${raw.replace(/\\/g, "/")}`;
  const parts: string[] = [];
  for (const seg of full.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  const resolved = `/${parts.join("/")}`;
  if (resolved !== cleanRoot && !resolved.startsWith(`${cleanRoot}/`)) {
    throw new WorkspaceError("path_outside_workspace", `Path is outside the workspace: ${input}`);
  }
  return resolved;
}

export function relativeToRoot(root: string, absolute: string): string {
  const cleanRoot = root.replace(/\/+$/, "");
  if (absolute === cleanRoot) return ".";
  return absolute.startsWith(`${cleanRoot}/`) ? absolute.slice(cleanRoot.length + 1) : absolute;
}

export function truncate(
  text: string,
  max = MAX_OUTPUT_CHARS,
): { text: string; truncated: boolean } {
  if (text.length <= max) return { text, truncated: false };
  return {
    text: `${text.slice(0, max)}\n[output truncated: ${text.length - max} more chars]`,
    truncated: true,
  };
}

const SECRET_TOKENS: RegExp[] = [
  /dtn_[a-zA-Z0-9_]{20,}/g,
  /\bsk-[a-zA-Z0-9_-]{16,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /Authorization:\s*(?:Basic|Bearer)\s+[A-Za-z0-9._~+/=-]+/gi,
  /eC1hY2Nlc3MtdG9rZW46[A-Za-z0-9+/=]+/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/g,
];
const SECRET_ASSIGNMENT = /(api[_-]?key|token|secret|password)(["']?\s*[:=]\s*["']?)[^\s"']{8,}/gi;

export function redactSecrets(text: string): string {
  let out = text;
  for (const re of SECRET_TOKENS) out = out.replace(re, "[REDACTED]");
  return out.replace(SECRET_ASSIGNMENT, "$1$2[REDACTED]");
}

export function sanitizeOutput(
  text: string,
  max = MAX_OUTPUT_CHARS,
): { text: string; truncated: boolean } {
  return truncate(redactSecrets(stripTerminalControls(text)), max);
}

export function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

export function toolError(code: ToolError["code"], message: string): ToolExecutionResult {
  return { ok: false, error: { code, message } };
}

export function errorFrom(err: unknown): ToolExecutionResult {
  if (err instanceof WorkspaceError) return toolError(err.code, err.message);
  const message = err instanceof Error ? err.message : String(err);
  return toolError("backend_error", redactSecrets(message));
}

export function clampTimeout(ms: number | undefined): number {
  const v = ms ?? DEFAULT_TIMEOUT_MS;
  return Math.max(1_000, Math.min(v, MAX_TIMEOUT_MS));
}

/** Rejects when the signal aborts; the underlying call is not cancelled, only abandoned. */
export function raceAbort<T>(p: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return p;
  if (signal.aborted) return Promise.reject(new WorkspaceError("cancelled", "Cancelled."));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new WorkspaceError("cancelled", "Cancelled."));
    signal.addEventListener("abort", onAbort, { once: true });
    p.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}
