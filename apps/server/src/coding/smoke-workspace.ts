import { DaytonaWorkspace } from "./adapters/daytona";
import { createDaytonaClient, loadDaytonaConfig } from "./daytona-sandbox";
import { CodingToolRuntime } from "./tools";

const config = loadDaytonaConfig();
const daytona = createDaytonaClient(config);
const ctx = {
  orgId: "smoke",
  agentId: "smoke",
  userId: "smoke",
  conversationId: `smoke-${Date.now()}`,
};

const rt = new CodingToolRuntime((c) =>
  DaytonaWorkspace.create(daytona, {
    snapshot: config.snapshot,
    taskId: c.conversationId,
    userId: c.userId,
    ttlMinutes: 30,
    autoStopMinutes: 5,
  }),
);

let failed = false;
const step = async (name: string, args: unknown, check: (r: any) => boolean) => {
  const r = JSON.parse(await rt.run(name, args, ctx));
  const ok = check(r);
  if (!ok) failed = true;
  console.log(
    `${ok ? "PASS" : "FAIL"} ${name} ${JSON.stringify(args).slice(0, 80)}${ok ? "" : `\n  -> ${JSON.stringify(r).slice(0, 400)}`}`,
  );
};
const approvedStep = async (name: string, args: unknown, check: (r: any) => boolean) => {
  const requested = JSON.parse(await rt.run(name, args, ctx));
  if (requested.error?.code !== "approval_required") {
    failed = true;
    console.log(`FAIL ${name} did not request approval\n  -> ${JSON.stringify(requested)}`);
    return;
  }
  const r = JSON.parse(await rt.runApproved(name, args, ctx));
  const ok = check(r);
  if (!ok) failed = true;
  console.log(
    `${ok ? "PASS" : "FAIL"} approved ${name} ${JSON.stringify(args).slice(0, 80)}${ok ? "" : `\n  -> ${JSON.stringify(r).slice(0, 400)}`}`,
  );
};

try {
  await step("workspace_create", {}, (r) => r.ok);
  await approvedStep(
    "apply_patch",
    {
      ops: [
        {
          type: "write",
          path: "src/math.ts",
          content: "export const add = (a: number, b: number) => a + b;\n",
        },
        {
          type: "write",
          path: "src/math.test.ts",
          content:
            'import { expect, test } from "bun:test";\nimport { add } from "./math";\ntest("add", () => expect(add(1, 2)).toBe(3));\n',
        },
      ],
    },
    (r) => r.ok,
  );
  await step("file_list", { path: "src" }, (r) => r.data?.length === 2);
  await step("file_read", { path: "src/math.ts" }, (r) => r.stdout?.includes("add"));
  await step("file_search", { query: "add" }, (r) => r.data?.length >= 2);
  await approvedStep(
    "apply_patch",
    { ops: [{ type: "replace", path: "src/math.ts", oldText: "a + b", newText: "a + b + 0" }] },
    (r) => r.ok,
  );
  await approvedStep(
    "apply_patch",
    { ops: [{ type: "replace", path: "src/math.ts", oldText: "nonexistent", newText: "x" }] },
    (r) => r.error?.code === "patch_conflict",
  );
  await step(
    "file_read",
    { path: "../../etc/passwd" },
    (r) => r.error?.code === "path_outside_workspace",
  );
  await step("command_run", { command: "bun --version" }, (r) => r.ok || r.exitCode === 127);
  await step("command_run", { command: "bun test", timeoutMs: 60000 }, (r) => {
    console.log(
      `  bun test -> ok=${r.ok} exit=${r.exitCode} ${String(r.stdout ?? r.error?.message)
        .split("\n")
        .slice(-3)
        .join(" | ")}`,
    );
    return r.exitCode !== undefined;
  });
  await step("command_run", { command: "ls src" }, (r) => r.ok && r.stdout.includes("math.ts"));
  await step("command_run", { command: "rm -rf src" }, (r) => r.error?.code === "command_denied");
  await step(
    "command_run",
    { command: "bun install" },
    (r) => r.error?.code === "approval_required",
  );
  await step("git_status", {}, (r) => r.data?.changedFiles?.length >= 1);
  await step("git_diff", {}, (r) => r.stdout?.includes("math.ts"));
  await step("workspace_stop", {}, (r) => r.ok);
  await step("workspace_open", {}, (r) => r.ok && r.data.restarted === true);
  await step("file_read", { path: "src/math.ts" }, (r) => r.stdout?.includes("a + b + 0"));
} finally {
  await step("workspace_destroy", {}, (r) => r.ok);
}
console.log(failed ? "SMOKE FAILED" : "SMOKE OK");
process.exit(failed ? 1 : 0);
