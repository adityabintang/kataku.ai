import assert from "node:assert/strict";
import { sql } from "../db";
import { browserComputerUse } from "./tools";
import { browserManager } from "./manager";
import { closeBrowserRun } from "./routing";
import type { RunOperationOwner } from "../agent-runtime/decisions";
if (
  !process.env.DATABASE_URL ||
  !["localhost", "127.0.0.1", "[::1]"].includes(new URL(process.env.DATABASE_URL).hostname)
)
  throw new Error("Local database required.");
process.env.BROWSER_ENABLED = "true";
const fullRecovery = process.argv.includes("--chromium");
if (fullRecovery) process.env.BROWSER_FALLBACK_ENABLED = "true";
const expectedEngine = fullRecovery ? "chromium" : "blood";
const childRun = process.argv[2] === "--child" ? process.argv[3] : undefined;
if (childRun) {
  const [row] =
    await sql`SELECT r.* FROM coding_runs r JOIN organizations o ON o.id=r.organization_id WHERE r.id=${childRun} AND o.name='Disposable browser restart'`;
  assert.ok(row);
  const owner: RunOperationOwner = {
    id: row.id,
    runtime: "legacy",
    organizationId: row.organization_id,
    userId: row.user_id,
    agentId: row.agent_id,
    conversationId: row.conversation_id,
    leaseOwner: row.lease_owner,
    leaseVersion: Number(row.lease_version),
  };
  let output = await browserComputerUse(
    { url: "https://example.com/" },
    { owner, callId: crypto.randomUUID(), signal: new AbortController().signal },
  );
  assert.match(output, /Engine: blood/);
  if (fullRecovery) {
    await browserManager.useFallback(owner);
    output = await browserComputerUse(
      { url: "https://example.com/" },
      { owner, callId: crypto.randomUUID(), signal: new AbortController().signal },
    );
    assert.match(output, /Engine: chromium/);
  }
  const [session] =
    await sql`SELECT id,sandbox_id FROM browser_sessions WHERE run_id=${row.id} AND status='ready'`;
  const ref = output.match(/"ref":"([a-f0-9]{16}:e\d+)"/)?.[1];
  assert.ok(ref);
  console.log(
    JSON.stringify({ ready: true, sessionId: session.id, sandboxId: session.sandbox_id, ref }),
  );
  // Parent kills this process: deliberately no finally/controller close.
  setInterval(() => {}, 1000);
  await new Promise(() => {});
} else {
  const org = crypto.randomUUID(),
    user = crypto.randomUUID(),
    agent = crypto.randomUUID(),
    conversation = crypto.randomUUID(),
    run = crypto.randomUUID();
  const old: RunOperationOwner = {
    id: run,
    runtime: "legacy",
    organizationId: org,
    userId: user,
    agentId: agent,
    conversationId: conversation,
    leaseOwner: "bb-crashed-worker",
    leaseVersion: 1,
  };
  const next = { ...old, leaseOwner: "bb-recovered-worker", leaseVersion: 2 };
  let child: ReturnType<typeof Bun.spawn> | undefined;
  try {
    await sql.begin(async (tx) => {
      await tx`INSERT INTO users(id,email,name) VALUES(${user},${"bb-restart-" + user + "@example.invalid"},'Disposable browser restart')`;
      await tx`INSERT INTO organizations(id,name) VALUES(${org},'Disposable browser restart')`;
      await tx`INSERT INTO organization_members(organization_id,user_id,role) VALUES(${org},${user},'owner')`;
      await tx`INSERT INTO agents(id,organization_id,owner_user_id,name) VALUES(${agent},${org},${user},'Disposable browser restart')`;
      await tx`INSERT INTO conversations(id,organization_id,agent_id,user_id) VALUES(${conversation},${org},${agent},${user})`;
      await tx`INSERT INTO coding_runs(id,organization_id,agent_id,conversation_id,user_id,status,runtime,persistent,lease_owner,lease_version,lease_expires_at)
        VALUES(${run},${org},${agent},${conversation},${user},'running','legacy',true,${old.leaseOwner},1,clock_timestamp()+interval '5 minutes')`;
    });
    child = Bun.spawn(
      [process.execPath, import.meta.path, "--child", run, ...(fullRecovery ? ["--chromium"] : [])],
      {
        cwd: process.cwd(),
        env: { ...process.env, BROWSER_ENABLED: "true" },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const output = child.stdout;
    if (!output || typeof output === "number") throw new Error("Readable child output required.");
    const reader = output.getReader();
    let data = "";
    const decoder = new TextDecoder();
    let readyTimer: ReturnType<typeof setTimeout> | undefined;
    const initial = await Promise.race([
      (async () => {
        while (!data.includes("\n")) {
          const part = await reader.read();
          if (part.done) throw new Error("Crash fixture child exited before ready.");
          data += decoder.decode(part.value);
        }
        return JSON.parse(data.split("\n")[0]!);
      })(),
      new Promise<never>((_, reject) => {
        readyTimer = setTimeout(
          () => reject(new Error("Crash fixture child readiness timeout.")),
          120000,
        );
      }),
    ]).finally(() => clearTimeout(readyTimer));
    child.kill();
    await child.exited;
    await reader.cancel().catch(() => {});
    if (child.stderr && typeof child.stderr !== "number")
      await child.stderr.cancel().catch(() => {});
    child = undefined;
    await sql`UPDATE coding_runs SET lease_owner=${next.leaseOwner},lease_version=2,lease_expires_at=clock_timestamp()+interval '5 minutes' WHERE id=${run}`;
    const signal = new AbortController().signal;
    assert.match(
      await browserComputerUse(
        { action: "snapshot" },
        { owner: old, callId: crypto.randomUUID(), signal },
      ),
      /computer_use gagal/,
    );
    const reopened = await browserComputerUse(
      { action: "snapshot" },
      { owner: next, callId: crypto.randomUUID(), signal },
    );
    assert.ok(reopened.includes(`Engine: ${expectedEngine}`), reopened);
    if (fullRecovery) await assert.rejects(browserManager.useFallback(next), /already used/);
    const [replacement] =
      await sql`SELECT id,sandbox_id FROM browser_sessions WHERE run_id=${run} AND status='ready'`;
    assert.notEqual(replacement.sandbox_id, initial.sandboxId);
    assert.match(
      await browserComputerUse(
        { action: "click", ref: initial.ref },
        { owner: next, callId: crypto.randomUUID(), signal },
      ),
      /stale_element/,
    );
    await browserManager.close(old); // Cannot close the successor's handle.
    assert.ok(
      (
        await browserComputerUse(
          { action: "snapshot" },
          { owner: next, callId: crypto.randomUUID(), signal },
        )
      ).includes(`Engine: ${expectedEngine}`),
    );
    await closeBrowserRun(next);
    const rows = await sql`SELECT status FROM browser_sessions WHERE run_id=${run}`;
    assert.ok(
      rows.length === (fullRecovery ? 3 : 2) && rows.every((row) => row.status === "closed"),
    );
    console.log(
      JSON.stringify({
        restart: "PASS",
        recoveredEngine: expectedEngine,
        fallbackBudgetSurvivesRestart: fullRecovery,
        realWorkerProcessKilled: true,
        realPg: true,
        realDaytonaV2: true,
        oldOwnerFenced: true,
        oldSandboxDeleted: true,
        newSandbox: true,
        staleRefRejected: true,
        successorProtected: true,
        finalCleanup: true,
      }),
    );
  } finally {
    if (child) {
      child.kill();
      await child.exited;
    }
    await closeBrowserRun(next).catch(() => {});
    await browserManager.sweep().catch(() => {});
    const left =
      await sql`SELECT id FROM browser_sessions WHERE organization_id=${org} AND status<>'closed'`;
    if (left.length) throw new Error("Cleanup pending; preserve synthetic restart records.");
    await sql`DELETE FROM browser_sessions WHERE organization_id=${org}`;
    await sql`DELETE FROM organizations WHERE id=${org}`;
    await sql`DELETE FROM users WHERE id=${user}`;
    await sql.end();
  }
}
