import type { ToolExecutionResult } from "./coding/types";

export const SHELL_APPROVAL_TTL_MS = 10 * 60 * 1000;
const SHELL_TIMEOUT_MS = 15_000;
const SHELL_MAX_OUTPUT_CHARS = 8_000;
const SHELL_MAX_COMMAND_CHARS = 500;

export type ShellValidation = { ok: true; command: string } | { ok: false; error: string };

// Prefix rules are checked against the normalized command string. Anything that can
// write, chain, redirect, substitute, install, or reach the network is rejected.
const READ_ONLY_PREFIXES: Array<{ prefix: string; stripTrailingSpace?: boolean }> = [
  { prefix: "pwd" },
  { prefix: "cd" },
  { prefix: "dir" },
  { prefix: "ls" },
  { prefix: "tree" },
  { prefix: "type" },
  { prefix: "cat" },
  { prefix: "more" },
  { prefix: "head" },
  { prefix: "tail" },
  { prefix: "findstr" },
  { prefix: "find" },
  { prefix: "where" },
  { prefix: "which" },
  { prefix: "whoami" },
  { prefix: "hostname" },
  { prefix: "echo" },
  { prefix: "git status" },
  { prefix: "git log" },
  { prefix: "git diff" },
  { prefix: "git show" },
  { prefix: "git branch" },
  { prefix: "git rev-parse" },
  { prefix: "bun --version" },
  { prefix: "node --version", stripTrailingSpace: true },
  { prefix: "npm --version", stripTrailingSpace: true },
];

const DENIED_PATTERNS: RegExp[] = [
  /[;&|`]/, // chaining, pipes, command substitution
  /\$\(/,
  />\s*\S/, // redirect write/append
  /<\s*\S/, // redirect input
  /%[A-Za-z_][A-Za-z0-9_]*%/, // cmd env expansion can hide targets
  /\$(env|home|pwd|profile|host|psversiontable)\b/i, // powershell variable expansion
  /\.\.(\/|\\)/, // parent traversal
  /(^|\s)[A-Za-z]:\\/, // absolute windows path
  /(^|\s)\/(etc|usr|bin|sbin|var|home|root|tmp|windows|system32)\b/i,
  /(^|\s)~(\/|\\)/, // home shortcut
];

// Destructive, network, and interpreter verbs are only dangerous in command
// position. Chaining is already rejected, so matching them mid-arguments would
// false-positive on filenames such as README.md.
const BLOCKED_FIRST_TOKENS = new Set([
  "del",
  "erase",
  "rm",
  "rmdir",
  "rd",
  "move",
  "mv",
  "copy",
  "cp",
  "ren",
  "rename",
  "mkdir",
  "md",
  "touch",
  "format",
  "shutdown",
  "reboot",
  "taskkill",
  "kill",
  "curl",
  "wget",
  "ping",
  "tracert",
  "nslookup",
  "netstat",
  "ipconfig",
  "net",
  "sc",
  "reg",
  "powershell",
  "pwsh",
  "cmd",
  "bash",
  "sh",
  "python",
  "python3",
  "node",
  "bun",
  "npm",
  "npx",
  "bunx",
  "start",
  "explorer",
  "notepad",
  "code",
  "invoke-webrequest",
  "invoke-restmethod",
  "iwr",
  "irm",
  "start-process",
]);
const GIT_MUTATING =
  /^(add|commit|push|pull|checkout|switch|reset|clean|stash|merge|rebase|restore|rm|mv|clone|fetch)\b/;

const EXACT_VERSION_COMMANDS = ["node --version", "bun --version", "npm --version"];

function normalizeCommand(raw: string) {
  return raw.replace(/\s+/g, " ").trim();
}

export function validateShellCommand(input: unknown): ShellValidation {
  const command = normalizeCommand(String(input ?? ""));
  if (!command) return { ok: false, error: "Perintah shell kosong." };
  if (command.length > SHELL_MAX_COMMAND_CHARS)
    return {
      ok: false,
      error: `Perintah shell terlalu panjang (maks ${SHELL_MAX_COMMAND_CHARS} karakter).`,
    };
  if (/[\r\n]/.test(String(input ?? "")))
    return { ok: false, error: "Perintah shell hanya boleh satu baris." };
  if (EXACT_VERSION_COMMANDS.includes(command.toLowerCase())) return { ok: true, command };
  const firstToken = (command.split(" ")[0] ?? "").toLowerCase();
  const gitSubcommand = firstToken === "git" ? (command.split(" ")[1] ?? "") : "";
  if (BLOCKED_FIRST_TOKENS.has(firstToken) || GIT_MUTATING.test(gitSubcommand))
    return {
      ok: false,
      error:
        "Perintah ditolak: mode shell hanya read-only dalam folder kerja server. Redirect, rantai perintah, penulisan file, penghapusan, instalasi, jaringan, dan akses di luar folder kerja tidak diizinkan.",
    };
  for (const pattern of DENIED_PATTERNS) {
    if (pattern.test(command))
      return {
        ok: false,
        error:
          "Perintah ditolak: mode shell hanya read-only dalam folder kerja server. Redirect, rantai perintah, penulisan file, penghapusan, instalasi, jaringan, dan akses di luar folder kerja tidak diizinkan.",
      };
  }
  const lower = command.toLowerCase();
  const allowed = READ_ONLY_PREFIXES.some(({ prefix, stripTrailingSpace }) =>
    stripTrailingSpace
      ? lower === prefix || lower.startsWith(`${prefix} `)
      : lower === prefix || lower.startsWith(`${prefix} `) || lower.startsWith(`${prefix}/`),
  );
  if (!allowed)
    return {
      ok: false,
      error:
        "Perintah ditolak: hanya perintah read-only yang diawali dir, ls, type, cat, findstr, where, whoami, hostname, echo, pwd, git status/log/diff/show/branch, atau cek versi yang diizinkan. Minta pengguna menjalankan perintah lain sendiri.",
    };
  return { ok: true, command };
}

export function shellCwd() {
  return process.cwd();
}

/** Bound SDK approvals use asynchronous execution so lease heartbeats and Stop
 * can run while the command is active. This function never retries a process. */
export async function runApprovedShellCommand(
  command: string,
  options: { cwd: string; signal: AbortSignal },
): Promise<ToolExecutionResult> {
  const validated = validateShellCommand(command);
  if (!validated.ok || validated.command !== command || options.cwd !== shellCwd()) {
    return {
      ok: false,
      error: {
        code: "command_denied",
        message: "Perintah atau folder kerja persetujuan tidak lagi sesuai kebijakan.",
      },
    };
  }
  if (options.signal.aborted)
    return {
      ok: false,
      error: { code: "cancelled", message: "Eksekusi dibatalkan sebelum dimulai." },
    };
  const started = Date.now();
  const windows = process.platform === "win32";
  let timedOut = false;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let abort: (() => void) | undefined;
  const cancelReads = new Set<() => void>();
  try {
    const proc = Bun.spawn(
      [
        windows ? process.env.ComSpec || "cmd.exe" : "/bin/sh",
        ...(windows ? ["/d", "/s", "/c"] : ["-c"]),
        command,
      ],
      {
        cwd: options.cwd,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
        env: { ...process.env, NO_COLOR: "1" },
      },
    );
    const kill = () => {
      try {
        proc.kill();
      } catch {
        /* Process may already have exited. */
      }
      for (const cancel of cancelReads) cancel();
    };
    abort = kill;
    options.signal.addEventListener("abort", abort, { once: true });
    if (options.signal.aborted) kill();
    timeout = setTimeout(() => {
      timedOut = true;
      kill();
    }, SHELL_TIMEOUT_MS);
    const read = async (stream: ReadableStream<Uint8Array>) => {
      const reader = stream.getReader();
      const cancel = () => {
        void reader.cancel().catch(() => undefined);
      };
      cancelReads.add(cancel);
      const decoder = new TextDecoder();
      let text = "";
      try {
        while (true) {
          const part = await reader.read();
          if (part.done) break;
          const chunk = decoder.decode(part.value, { stream: true });
          if (text.length < SHELL_MAX_OUTPUT_CHARS)
            text += chunk.slice(0, SHELL_MAX_OUTPUT_CHARS - text.length);
        }
        return (text + decoder.decode()).slice(0, SHELL_MAX_OUTPUT_CHARS);
      } finally {
        cancelReads.delete(cancel);
        reader.releaseLock();
      }
    };
    const [exitCode, stdout, stderr] = await Promise.all([
      proc.exited,
      read(proc.stdout),
      read(proc.stderr),
    ]);
    const result = { stdout, stderr, exitCode, durationMs: Date.now() - started };
    if (options.signal.aborted)
      return {
        ...result,
        ok: false,
        error: {
          code: "cancelled",
          message: "Perintah dihentikan; hasilnya memerlukan pemeriksaan.",
        },
      };
    if (timedOut)
      return {
        ...result,
        ok: false,
        error: {
          code: "timeout",
          message: "Perintah melewati batas waktu; hasilnya memerlukan pemeriksaan.",
        },
      };
    return exitCode === 0
      ? { ...result, ok: true }
      : {
          ...result,
          ok: false,
          error: { code: "command_failed", message: `Perintah selesai dengan kode ${exitCode}.` },
        };
  } catch {
    abort?.();
    return {
      ok: false,
      durationMs: Date.now() - started,
      error: { code: "backend_error", message: "Hasil eksekusi shell tidak dapat dipastikan." },
    };
  } finally {
    if (timeout) clearTimeout(timeout);
    if (abort) options.signal.removeEventListener("abort", abort);
  }
}

export function runShellCommand(command: string): Promise<string> {
  const isWindows = process.platform === "win32";
  const shell = isWindows ? process.env.ComSpec || "cmd.exe" : "/bin/sh";
  let out = "";
  let err = "";
  let code: number | null = null;
  let timedOut = false;
  try {
    const proc = Bun.spawnSync(
      [shell, isWindows ? "/d" : "-c", ...(isWindows ? ["/s", "/c"] : []), command].filter(
        Boolean,
      ) as string[],
      {
        cwd: shellCwd(),
        timeout: SHELL_TIMEOUT_MS,
        windowsHide: true,
        env: { ...process.env, NO_COLOR: "1" },
      },
    );
    out = new TextDecoder().decode(proc.stdout).trim();
    err = new TextDecoder().decode(proc.stderr).trim();
    code = proc.exitCode;
    timedOut = proc.exitedDueToTimeout === true;
  } catch (error) {
    return Promise.resolve(
      `Perintah gagal dijalankan: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const lines = [
    `$ ${command}`,
    `Folder kerja: ${shellCwd()}`,
    `Status: ${timedOut ? `berhenti setelah ${SHELL_TIMEOUT_MS}ms` : `selesai (kode ${code ?? "tidak diketahui"})`}`,
  ];
  if (out) lines.push("", "Output:", truncate(out));
  if (err) lines.push("", "Error output:", truncate(err));
  if (!out && !err) lines.push("", "(tidak ada output)");
  return Promise.resolve(lines.join("\n"));
}

function truncate(text: string) {
  if (text.length <= SHELL_MAX_OUTPUT_CHARS) return text;
  return `${text.slice(0, SHELL_MAX_OUTPUT_CHARS)}\n... (output dipotong, total ${text.length} karakter)`;
}
