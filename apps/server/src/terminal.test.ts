import { describe, expect, test } from "bun:test";
import { stripTerminalControls } from "./terminal";
import { sanitizeOutput } from "./coding/workspace";
import { summarizeToolOutput } from "./coding/agent-run";

describe("stripTerminalControls", () => {
  test("removes ANSI color and cursor sequences from CLI output", () => {
    const dirty =
      "\u001b[38;5;250m███████╗\u001b[0m\n\u001b[?25l│\n◇  Source: x\n\u001b[?25h\u001b[?25l│\n◒  Fetching…\u001b[1G\u001b[J◐  Fetching…\u001b[1G\u001b[J◇  Repository cloned\n\u001b[?25h selesai";
    const clean = stripTerminalControls(dirty);
    expect(clean).not.toContain("\u001b");
    expect(clean).not.toContain("[38;5;250m");
    expect(clean).toContain("Source: x");
    expect(clean).toContain("selesai");
  });

  test("keeps readable lines and removes control characters", () => {
    expect(stripTerminalControls("ok\r\nbaris\tkedua\u0007")).toBe("ok\nbaris\tkedua");
  });
});

describe("sanitizeOutput", () => {
  test("strips terminal controls before redaction and truncation", () => {
    const out = sanitizeOutput("\u001b[31merror\u001b[0m api_key=super-secret-value");
    expect(out.text).not.toContain("\u001b");
    expect(out.text).not.toContain("super-secret-value");
    expect(out.text).toContain("[REDACTED]");
  });
});

describe("summarizeToolOutput", () => {
  test("does not expose raw terminal escapes in activity output", () => {
    const summary = summarizeToolOutput(
      JSON.stringify({ stdout: "\u001b[32mPASS\u001b[0m 3 test", exitCode: 0, durationMs: 12 }),
    );
    expect(summary.output).toBe("PASS 3 test");
  });
});
