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
