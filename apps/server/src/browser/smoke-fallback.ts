import assert from "node:assert/strict";
import { sql, withTenant } from "../db";
import { assertRunOwnership } from "../agent-runtime/operation-context";
import type { RunOperationOwner } from "../agent-runtime/decisions";
import { browserComputerUse } from "./tools";
import { closeBrowserRun } from "./routing";
import { browserManager } from "./manager";
import { BrowserV2Adapter } from "./v2/adapter";
import { sweepBrowserScreenshots } from "./screenshots";
import type { BrowserActivity } from "./types";
if (
  !process.env.DATABASE_URL ||
  !["localhost", "127.0.0.1", "[::1]"].includes(new URL(process.env.DATABASE_URL).hostname)
)
  throw new Error("Local database required.");
process.env.BROWSER_ENABLED = "true";
process.env.BROWSER_FALLBACK_ENABLED = "true";
const [agent] =
  await sql`SELECT a.* FROM agents a JOIN organizations o ON o.id=a.organization_id WHERE o.name='SDK Pilot' AND a.name='SDK Pilot Agent'`;
assert.ok(agent);
const conversation = crypto.randomUUID(),
  run = crypto.randomUUID(),
  adapter = new BrowserV2Adapter(),
  activities: BrowserActivity[] = [];
const owner: RunOperationOwner = {
  id: run,
  runtime: "legacy",
  organizationId: agent.organization_id,
  userId: agent.owner_user_id,
  agentId: agent.id,
  conversationId: conversation,
  leaseOwner: null,
  leaseVersion: 0,
};
const signal = new AbortController().signal;
const call = (args: unknown, callId = crypto.randomUUID()) =>
  browserComputerUse(args, { owner, signal, callId, onActivity: (a) => activities.push(a) });
async function killOwnedEngine(engine: "blood" | "chromium") {
  await withTenant(owner.organizationId, owner.userId, (db) => assertRunOwnership(db, owner));
  const [row] =
    await sql`SELECT id,sandbox_id FROM browser_sessions WHERE run_id=${run} AND organization_id=${owner.organizationId} AND user_id=${owner.userId} AND status='ready'`;
  assert.ok(row?.sandbox_id);
  const sandbox = await adapter.get(row.sandbox_id);
  assert.equal(sandbox.labels?.["browser-session-id"], row.id);
  assert.equal(sandbox.labels?.organization, owner.organizationId);
  assert.equal(sandbox.labels?.user, owner.userId);
  assert.equal(sandbox.labels?.run, run);
  // Fixed trusted fault injection in this test's dedicated VM; never a model tool.
  const script = `import{readdir,readlink}from'node:fs/promises';let killed=0;for(const id of await readdir('/proc')){if(!/^\\d+$/.test(id))continue;try{const executable=await readlink('/proc/'+id+'/exe');if(process.argv[2]==='blood'?executable==='/usr/local/bin/blood-browser':executable.startsWith('/opt/ms-playwright/')&&(/\\/(chrome|chrome-headless-shell)$/.test(executable))){process.kill(Number(id),'SIGKILL');killed++;}}catch{}}console.log(JSON.stringify({killed}));`;
  await sandbox.fs.uploadFile(Buffer.from(script), "/tmp/kataku-kill-test-engine.mjs");
  const result = await sandbox.process.executeCommand(
    `node /tmp/kataku-kill-test-engine.mjs ${engine}`,
    "/opt/kataku-browser",
    undefined,
    10,
  );
  assert.equal(result.exitCode, 0);
  assert.ok(JSON.parse(result.result).killed > 0);
}
try {
  await sql`INSERT INTO conversations(id,organization_id,agent_id,user_id) VALUES(${conversation},${owner.organizationId},${agent.id},${owner.userId})`;
  await sql`INSERT INTO coding_runs(id,organization_id,agent_id,conversation_id,user_id,status,runtime,persistent) VALUES(${run},${owner.organizationId},${agent.id},${conversation},${owner.userId},'running','legacy',false)`;
  const initial = await call({ url: "https://example.com/" });
  assert.match(initial, /Engine: blood/);
  const ref = initial.match(/"ref":"([a-f0-9]{16}:e\d+)"/)?.[1];
  assert.ok(ref);
  await killOwnedEngine("blood");
  const recovered = await call({ action: "click", ref });
  assert.match(recovered, /Engine: chromium/);
  assert.match(recovered, /URL: https:\/\/example.com\//);
  assert.equal(activities.at(-1)?.fallbackReason, "render_failed");
  const captureId = crypto.randomUUID(),
    capture = await call({ action: "screenshot", fullPage: false }, captureId);
  assert.ok(capture.startsWith("Screenshot tersimpan: "));
  assert.equal(await call({ action: "screenshot", fullPage: false }, captureId), capture);
  assert.equal(activities.at(-1)?.engine, "chromium");
  await killOwnedEngine("chromium");
  assert.match(await call({ action: "snapshot" }), /^computer_use gagal/);
  assert.equal(
    Number((await sql`SELECT count(*) FROM browser_sessions WHERE run_id=${run}`)[0].count),
    2,
    "No third engine/session after Full fails.",
  );
  await closeBrowserRun(owner);
  console.log(
    JSON.stringify({
      fallback: "PASS",
      realDaytonaV2: true,
      forcedBloodCrash: true,
      fullFallbacks: 1,
      oldClickNotReplayed: true,
      newSourceUnchanged: true,
      fullScreenshotAndReplay: true,
      fullCrashNoThirdSession: true,
    }),
  );
} finally {
  await closeBrowserRun(owner).catch(() => {});
  await browserManager.sweep().catch(() => {});
  const sessions = await sql`SELECT id,status FROM browser_sessions WHERE run_id=${run}`;
  if (sessions.some((s) => s.status !== "closed"))
    throw new Error("Test cleanup pending; preserve local fallback conversation.");
  await sql`DELETE FROM conversations WHERE id=${conversation} AND organization_id=${owner.organizationId} AND user_id=${owner.userId}`;
  await sweepBrowserScreenshots();
  for (const session of sessions) await sql`DELETE FROM browser_sessions WHERE id=${session.id}`;
  const queued =
    await sql`SELECT storage_key FROM browser_screenshot_cleanup WHERE storage_key LIKE ${"browser-screenshots/" + owner.organizationId + "/" + conversation + "/%"}`;
  assert.equal(queued.length, 0, "Test screenshot object must be deleted.");
  await adapter.close();
  await sql.end();
}
