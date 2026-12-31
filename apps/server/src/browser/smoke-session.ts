import assert from "node:assert/strict";
import { sql } from "../db";
import { BrowserSessionStore } from "./session";
import { BrowserError } from "./types";
import type { RunOperationOwner } from "../agent-runtime/decisions";
if (
  !process.env.DATABASE_URL ||
  !["localhost", "127.0.0.1", "[::1]"].includes(new URL(process.env.DATABASE_URL).hostname)
)
  throw new Error("Local loopback database required.");
const store = new BrowserSessionStore();
const org = crypto.randomUUID(),
  otherOrg = crypto.randomUUID(),
  user = crypto.randomUUID(),
  otherUser = crypto.randomUUID(),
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
try {
  await sql.begin(async (tx) => {
    await tx`INSERT INTO users(id,email,name) VALUES(${user},${"bb-smoke-" + user + "@example.invalid"},'Browser smoke'),(${otherUser},${"bb-smoke-" + otherUser + "@example.invalid"},'Browser smoke')`;
    await tx`INSERT INTO organizations(id,name) VALUES(${org},'Disposable browser smoke'),(${otherOrg},'Disposable browser smoke')`;
    await tx`INSERT INTO organization_members(organization_id,user_id,role) VALUES(${org},${user},'owner'),(${otherOrg},${otherUser},'owner')`;
    await tx`INSERT INTO agents(id,organization_id,owner_user_id,name) VALUES(${agent},${org},${user},'Disposable browser smoke')`;
    await tx`INSERT INTO conversations(id,organization_id,agent_id,user_id) VALUES(${conversation},${org},${agent},${user})`;
    await tx`INSERT INTO coding_runs(id,organization_id,agent_id,conversation_id,user_id,status,runtime,persistent)
      VALUES(${run},${org},${agent},${conversation},${user},'running','legacy',false)`;
  });
  const source = "https://quotes.toscrape.com/js/";
  await sql`UPDATE coding_runs SET events=${sql.json([{
    type: "tool_finished", toolName: "computer_use", status: "done", sources: [{ url: source }],
  }])} WHERE id=${run}`;
  assert.equal(await store.recoveryUrl(owner, true), source);
  assert.equal(await store.recoveryUrl(owner), null);
  await assert.rejects(store.recoveryUrl({ ...owner, userId: otherUser }, true));
  const session = await store.reserve(owner, "fixture-controller");
  await store.assertOwned(owner, session, true);
  await assert.rejects(
    store.assertOwned({ ...owner, organizationId: otherOrg, userId: otherUser }, session),
  );
  const ready = await store.attach(owner, session, "fixture-" + crypto.randomUUID());
  await sql`UPDATE coding_runs SET lease_owner='fixture-next-worker',lease_version=1,lease_expires_at=clock_timestamp()+interval '5 minutes' WHERE id=${run}`;
  await assert.rejects(store.assertOwned(owner, ready));
  const next = { ...owner, leaseOwner: "fixture-next-worker", leaseVersion: 1 };
  await store.closeOwned(owner, ready);
  const [stillReady] = await sql`SELECT status FROM browser_sessions WHERE id=${ready.id}`;
  assert.equal(stillReady.status, "ready");
  await store.retirePrevious(next);
  const claim = await store.claimCleanup(ready.id, "fixture-cleanup-a");
  assert.ok(claim);
  assert.equal(await store.claimCleanup(ready.id, "fixture-cleanup-b"), undefined);
  await assert.rejects(
    store.assertCleanup(ready),
    (error) => error instanceof BrowserError && error.code === "lease_lost",
  );
  await store.assertCleanup(claim);
  await store.completeCleanup(claim);
  const replacement = await store.reserve(next, "fixture-controller-next");
  assert.notEqual(replacement.id, ready.id);
  await store.closeOwned(owner, replacement);
  await store.assertOwned(next, replacement);
  await store.closeOwned(next, replacement);
  const finalClaim = await store.claimCleanup(replacement.id, "fixture-cleanup-final");
  assert.ok(finalClaim);
  await store.completeCleanup(finalClaim);
  console.log(
    "Browser session smoke PASS: real local PostgreSQL; synthetic scoped records, wrong tenant rejected, run lease takeover fences old worker, one cleanup owner, successor session protected. No real sandbox or LLM involved.",
  );
} finally {
  await sql`DELETE FROM browser_sessions WHERE organization_id IN (${org},${otherOrg})`;
  await sql`DELETE FROM organizations WHERE id IN (${org},${otherOrg})`;
  await sql`DELETE FROM users WHERE id IN (${user},${otherUser})`;
  await sql.end();
}
