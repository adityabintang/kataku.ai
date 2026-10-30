export type CommandVerdict =
  | { kind: "allow"; argv: string[] }
  | { kind: "approval"; reason: string }
  | { kind: "deny"; reason: string };

/** Splits a command into argv, honouring single and double quotes. Returns null on unbalanced quotes. */
export function tokenize(command: string): string[] | null {
  const out: string[] = [];
  let cur = "";
  let quote: '"' | "'" | null = null;
  let has = false;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!;
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === "\\" && quote === '"' && i + 1 < command.length) cur += command[++i];
      else cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      has = true;
    } else if (/\s/.test(ch)) {
      if (has || cur) out.push(cur);
      cur = "";
      has = false;
    } else {
      cur += ch;
      has = true;
    }
  }
  if (quote) return null;
  if (has || cur) out.push(cur);
  return out;
}

const SHELL_META = /[;&|`<>\n\r]|\$\(|\$\{/;

const ALWAYS_DENY = new Set([
  "sudo",
  "su",
  "doas",
  "rm",
  "rmdir",
  "mkfs",
  "dd",
  "format",
  "shutdown",
  "reboot",
  "chmod",
  "chown",
  "mount",
  "umount",
  "eval",
  "exec",
  "ssh",
  "scp",
  "nc",
  "ncat",
  "netcat",
  "curl",
  "wget",
  "env",
  "printenv",
]);

const READ_ONLY_GIT = new Set(["status", "diff", "log", "show", "branch", "rev-parse", "ls-files"]);
const APPROVAL_GIT = new Set([
  "commit",
  "push",
  "pull",
  "fetch",
  "merge",
  "rebase",
  "reset",
  "checkout",
  "clone",
  "tag",
  "stash",
  "cherry-pick",
  "add",
]);

const PKG_MANAGERS = new Set(["bun", "npm", "pnpm", "yarn"]);
const SAFE_SCRIPTS = new Set(["test", "lint", "typecheck", "build", "check", "format:check"]);
const INSTALL_VERBS = new Set([
  "install",
  "i",
  "add",
  "remove",
  "rm",
  "update",
  "upgrade",
  "ci",
  "link",
  "publish",
  "x",
  "dlx",
  "create",
]);

const READ_ONLY_UTILS = new Set([
  "ls",
  "cat",
  "head",
  "tail",
  "wc",
  "pwd",
  "echo",
  "grep",
  "find",
  "tree",
  "diff",
  "sort",
  "uniq",
  "cut",
  "stat",
  "file",
]);

const SENSITIVE_PATH =
  /(^|\/)(\.env[^/]*|\.ssh|\.aws|\.git-credentials|id_rsa[^/]*|\.npmrc)(\/|$)|^\/(etc|proc|sys|root|dev|var\/run)(\/|$)|169\.254\.169\.254|metadata\.google/;

export function classifyCommand(command: string): CommandVerdict {
  const trimmed = command.trim();
  if (!trimmed) return { kind: "deny", reason: "Empty command." };
  if (SHELL_META.test(trimmed)) {
    return {
      kind: "deny",
      reason: "Shell operators (; & | < > ` $()) are not allowed. Run one command at a time.",
    };
  }
  const argv = tokenize(trimmed);
  if (!argv?.length) return { kind: "deny", reason: "Command has unbalanced quotes." };
  const bin = argv[0]!.replace(/^.*\//, "");
  if (ALWAYS_DENY.has(bin)) return { kind: "deny", reason: `Command "${bin}" is not allowed.` };
  for (const a of argv.slice(1)) {
    if (SENSITIVE_PATH.test(a))
      return {
        kind: "deny",
        reason: `Argument touches a sensitive or out-of-workspace path: ${a}`,
      };
    if (a.startsWith("/") || a.split("/").includes("..")) {
      return { kind: "deny", reason: `Argument must stay inside the workspace: ${a}` };
    }
  }

  if (
    argv.length === 2 &&
    (argv[1] === "--version" || argv[1] === "-v") &&
    (bin === "git" || bin === "node" || bin === "tsc" || bin === "biome" || PKG_MANAGERS.has(bin))
  ) {
    return { kind: "allow", argv };
  }

  if (bin === "git") {
    const sub = argv.find((a, i) => i > 0 && !a.startsWith("-"));
    if (!sub) return { kind: "deny", reason: "git needs a subcommand." };
    if (
      argv.some((a) => a === "-c" || a.startsWith("--exec-path") || a.startsWith("--upload-pack"))
    ) {
      return { kind: "deny", reason: "git config overrides are not allowed." };
    }
    if (READ_ONLY_GIT.has(sub)) {
      if (sub === "branch" && argv.some((a) => /^-(d|D|m|M|c|C)$|^--(delete|move|copy)$/.test(a))) {
        return { kind: "approval", reason: "Modifying branches requires approval." };
      }
      return { kind: "allow", argv };
    }
    if (APPROVAL_GIT.has(sub)) return { kind: "approval", reason: `git ${sub} requires approval.` };
    return { kind: "deny", reason: `git ${sub} is not allowed.` };
  }

  if (PKG_MANAGERS.has(bin)) {
    const verb = argv[1];
    if (!verb) return { kind: "deny", reason: `${bin} needs a subcommand.` };
    if (INSTALL_VERBS.has(verb))
      return {
        kind: "approval",
        reason: `${bin} ${verb} changes dependencies and requires approval.`,
      };
    if (verb === "test" || verb === "t") return { kind: "allow", argv };
    if (verb === "run" && argv[2] && SAFE_SCRIPTS.has(argv[2])) return { kind: "allow", argv };
    if (verb === "run")
      return {
        kind: "approval",
        reason: `Script "${argv[2] ?? ""}" is not in the safe list (test, lint, typecheck, build, check).`,
      };
    if (SAFE_SCRIPTS.has(verb) && bin !== "bun") return { kind: "allow", argv };
    return { kind: "deny", reason: `${bin} ${verb} is not allowed.` };
  }

  if (bin === "tsc" || bin === "biome") return { kind: "allow", argv };

  if (READ_ONLY_UTILS.has(bin)) {
    if (bin === "find" && argv.some((a) => /^-(exec|execdir|delete|ok|okdir|fprint.*)$/.test(a))) {
      return { kind: "deny", reason: "find with -exec/-delete is not allowed." };
    }
    return { kind: "allow", argv };
  }

  return {
    kind: "approval",
    reason: `Command "${bin}" is not on the allowlist and requires approval.`,
  };
}
