import { describe, expect, test } from "bun:test";
import { validateShellCommand } from "./shell-tool";

describe("validateShellCommand", () => {
  test("allows read-only commands", () => {
    expect(validateShellCommand("dir").ok).toBe(true);
    expect(validateShellCommand("git status").ok).toBe(true);
    expect(validateShellCommand("type README.md").ok).toBe(true);
    expect(validateShellCommand("node --version").ok).toBe(true);
    expect(validateShellCommand("bun --version").ok).toBe(true);
    expect(validateShellCommand("npm --version").ok).toBe(true);
  });

  test("rejects writes, chaining, redirects, network, installs", () => {
    expect(validateShellCommand("del file.txt").ok).toBe(false);
    expect(validateShellCommand("dir > out.txt").ok).toBe(false);
    expect(validateShellCommand("git status & del x").ok).toBe(false);
    expect(validateShellCommand("cat ../secret.txt").ok).toBe(false);
    expect(validateShellCommand("curl https://example.com").ok).toBe(false);
    expect(validateShellCommand("npm install zod").ok).toBe(false);
    expect(validateShellCommand("node script.js").ok).toBe(false);
    expect(validateShellCommand("echo halo > file.txt").ok).toBe(false);
    expect(validateShellCommand("dir\ndel x").ok).toBe(false);
    expect(validateShellCommand("").ok).toBe(false);
  });
});
