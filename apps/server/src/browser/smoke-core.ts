import assert from "node:assert/strict";
import { sql } from "../db";
import { browserComputerUse } from "./tools";
import { closeBrowserRun } from "./routing";
import { browserManager } from "./manager";
import type { RunOperationOwner } from "../agent-runtime/decisions";
import { browserRoutes } from "./routes";
import { sweepBrowserScreenshots } from "./screenshots";
import { sha256 } from "../crypto";
import { sweepBrowserSessionsIfPresent } from "./cleanup";
if (
  !process.env.DATABASE_URL ||
  !["localhost", "127.0.0.1", "[::1]"].includes(new URL(process.env.DATABASE_URL).hostname)
)
  throw new Error("Local database required.");
process.env.BROWSER_ENABLED = "true";
if (process.argv.includes("--fallback")) process.env.BROWSER_FALLBACK_ENABLED = "true";
const org = crypto.randomUUID(),
  user = crypto.randomUUID(),
  agent = crypto.randomUUID(),
  conversation = crypto.randomUUID(),
  run = crypto.randomUUID();
const owner: RunOperationOwner = {
  id: run,
  runtime: "legacy",
  organizationId: org,
  userId: user,
  agentId: agent,
  conversationId: conversation,
  leaseOwner: null,
  leaseVersion: 0,
};
const abort = new AbortController();
const call = async (args: unknown) =>
  browserComputerUse(args, { owner, callId: crypto.randomUUID(), signal: abort.signal });
try {
  await sql.begin(async (tx) => {
    await tx`INSERT INTO users(id,email,name) VALUES(${user},${"browser-core-" + user + "@example.invalid"},'Disposable browser core')`;
    await tx`INSERT INTO organizations(id,name) VALUES(${org},'Disposable browser core')`;
    await tx`INSERT INTO organization_members(organization_id,user_id,role) VALUES(${org},${user},'owner')`;
    await tx`INSERT INTO agents(id,organization_id,owner_user_id,name) VALUES(${agent},${org},${user},'Disposable browser core')`;
    await tx`INSERT INTO conversations(id,organization_id,agent_id,user_id) VALUES(${conversation},${org},${agent},${user})`;
    await tx`INSERT INTO coding_runs(id,organization_id,agent_id,conversation_id,user_id,status,runtime,persistent) VALUES(${run},${org},${agent},${conversation},${user},'running','legacy',false)`;
  });
  const screenshotOnly = process.argv.includes("--screenshot-only");
  const http = await call({
    url: screenshotOnly ? "https://example.com/" : "https://www.iana.org/help/example-domains",
  });
  assert.match(http, screenshotOnly ? /Engine: blood/ : /Engine: http/);
  if (!screenshotOnly) {
    assert.equal(
      Number((await sql`SELECT count(*) FROM browser_sessions WHERE run_id=${run}`)[0].count),
      0,
    );
    console.log(JSON.stringify({ phase: "http-first", pass: true, sandboxes: 0 }));
  }
  const rendered = await call({ action: "snapshot" });
  assert.match(rendered, /Engine: blood/);
  const [session] = await sql`SELECT * FROM browser_sessions WHERE run_id=${run}`;
  assert.ok(session?.sandbox_id);
  const scrolled = await call({ action: "scroll", direction: "down", pixels: 600 });
  assert.match(scrolled, /Engine: blood/);
  assert.equal(
    Number((await sql`SELECT count(*) FROM browser_sessions WHERE run_id=${run}`)[0].count),
    1,
  );
  const invalid = await call({ action: "evaluate", code: "alert(1)" });
  assert.match(invalid, /computer_use gagal/);
  if (process.argv.includes("--storage-failure")) {
    const configured = process.env.BROWSER_R2_PRIVATE_CONFIRMED;
    process.env.BROWSER_R2_PRIVATE_CONFIRMED = "false";
    assert.match(await call({ action: "screenshot" }), /storage_failed/);
    process.env.BROWSER_R2_PRIVATE_CONFIRMED = configured;
    assert.match(await call({ action: "extract_text" }), /Engine: blood/);
    console.log(
      JSON.stringify({
        phase: "storage-unavailable",
        pass: true,
        pageTextPreserved: true,
        uploadSkipped: true,
      }),
    );
  }
  if (process.argv.includes("--stop")) {
    await sql`UPDATE coding_runs SET stop_requested_at=clock_timestamp() WHERE id=${run}`;
    abort.abort();
    assert.match(await call({ action: "snapshot" }), /computer_use gagal/);
    for (let attempt = 0; attempt < 75; attempt++) {
      const [row] = await sql`SELECT status FROM browser_sessions WHERE id=${session.id}`;
      if (row.status === "closed") break;
      await Bun.sleep(200);
    }
    assert.equal(
      (await sql`SELECT status FROM browser_sessions WHERE id=${session.id}`)[0].status,
      "closed",
    );
    console.log(
      JSON.stringify({
        phase: "stop",
        pass: true,
        stopRequestAndSignal: true,
        furtherAccessDenied: true,
        sandboxDeleted: true,
      }),
    );
  }
  let screenshotId: string | undefined;
  if (process.argv.includes("--screenshot")) {
    if (!screenshotOnly && !process.argv.includes("--fallback"))
      assert.match(await call({ url: "https://example.com/" }), /Engine: blood/);
    const callId = crypto.randomUUID();
    const capture = () =>
      browserComputerUse(
        { action: "screenshot", fullPage: false },
        { owner, callId, signal: abort.signal },
      );
    const captured = await capture();
    if (!captured.startsWith("Screenshot tersimpan: ")) throw new Error(captured);
    const metadata = JSON.parse(captured.slice("Screenshot tersimpan: ".length));
    screenshotId = metadata.id;
    assert.equal(await capture(), captured);
    if (process.argv.includes("--quota")) {
      for (let count = 1; count < 10; count++)
        assert.ok((await call({ action: "screenshot" })).startsWith("Screenshot tersimpan: "));
      assert.match(await call({ action: "screenshot" }), /Screenshot limit reached/);
      assert.equal(
        Number((await sql`SELECT count(*) FROM browser_screenshots WHERE run_id=${run}`)[0].count),
        10,
      );
      console.log(
        JSON.stringify({
          phase: "quota",
          pass: true,
          realStoredImages: 10,
          eleventhRejected: true,
        }),
      );
    }
    assert.equal(
      Number((await sql`SELECT count(*) FROM browser_screenshots WHERE run_id=${run}`)[0].count),
      process.argv.includes("--quota") ? 10 : 1,
    );
    const token = crypto.randomUUID();
    await sql`INSERT INTO sessions(user_id,token_hash,expires_at) VALUES(${user},${sha256(token)},clock_timestamp()+interval '10 minutes')`;
    process.env.BROWSER_ENABLED = "false";
    const request = (download = false) =>
      browserRoutes.request(
        `/api/browser/screenshots/${screenshotId}${download ? "?download=1" : ""}`,
        { headers: { Authorization: `Bearer ${token}`, "X-Organization-Id": org } },
      );
    const viewed = await request();
    assert.equal(viewed.status, 200);
    assert.equal(viewed.headers.get("Content-Type"), "image/png");
    const png = Buffer.from(await viewed.arrayBuffer());
    assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
    const download = await request(true);
    assert.match(download.headers.get("Content-Disposition") ?? "", /^attachment/);
    await download.body?.cancel();
    process.env.BROWSER_ENABLED = "true";
    console.log(
      JSON.stringify({
        phase: "screenshot",
        pass: true,
        realR2: true,
        id: screenshotId,
        bytes: png.length,
        replayOneObject: true,
        ownerApi: true,
        featureOffRead: true,
        download: true,
      }),
    );
  }
  if (process.argv.includes("--rollback")) {
    process.env.BROWSER_ENABLED = "false";
    await sweepBrowserSessionsIfPresent();
    const active =
      await sql`SELECT id FROM browser_sessions WHERE run_id=${run} AND status<>'closed'`;
    assert.equal(active.length, 0);
    console.log(
      JSON.stringify({ phase: "rollback-flag-off", pass: true, activeSandboxesCleaned: true }),
    );
    process.env.BROWSER_ENABLED = "true";
  }
  await call({ action: "close" });
  const [closed] = await sql`SELECT status FROM browser_sessions WHERE id=${session.id}`;
  assert.equal(closed.status, "closed");
  if (screenshotId) {
    await sql`DELETE FROM conversations WHERE id=${conversation}`;
    await sweepBrowserScreenshots();
    const pending =
      await sql`SELECT storage_key FROM browser_screenshot_cleanup WHERE storage_key LIKE ${"browser-screenshots/" + org + "/%"}`;
    assert.equal(pending.length, 0, "R2 cascade cleanup must confirm deletion.");
    console.log(JSON.stringify({ phase: "screenshot-cascade-cleanup", pass: true, realR2: true }));
  }
  console.log(
    JSON.stringify({
      phase: "core",
      pass: true,
      realPostgres: true,
      realDaytonaV2: true,
      reusedOneSession: true,
      closeDeletedSandbox: true,
      llm: false,
    }),
  );
} finally {
  await closeBrowserRun(owner).catch(() => {});
  await browserManager.sweep().catch(() => {});
  const leftovers =
    await sql`SELECT id FROM browser_sessions WHERE organization_id=${org} AND status<>'closed'`;
  if (leftovers.length)
    throw new Error("Sandbox cleanup pending; preserve synthetic scope for recovery.");
  await sql`DELETE FROM browser_sessions WHERE organization_id=${org}`;
  await sql`DELETE FROM organizations WHERE id=${org}`;
  await sql`DELETE FROM users WHERE id=${user}`;
  await sql.end();
}
