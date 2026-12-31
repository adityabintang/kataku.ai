import assert from "node:assert/strict";
import { sql } from "../db";
import { sha256 } from "../crypto";
import { browserRoutes } from "./routes";
if (
  !process.env.DATABASE_URL ||
  !["localhost", "127.0.0.1", "[::1]"].includes(new URL(process.env.DATABASE_URL).hostname)
)
  throw new Error("Local database required.");
const org = crypto.randomUUID(),
  otherOrg = crypto.randomUUID(),
  user = crypto.randomUUID(),
  otherUser = crypto.randomUUID(),
  agent = crypto.randomUUID(),
  conversation = crypto.randomUUID(),
  run = crypto.randomUUID(),
  session = crypto.randomUUID(),
  shot = crypto.randomUUID();
const token = crypto.randomUUID(),
  otherToken = crypto.randomUUID(),
  key = `browser-screenshots/${org}/${conversation}/${run}/${shot}.png`;
const request = (path: string, credential?: string, organization = org) =>
  browserRoutes.request(path, {
    headers: {
      "X-Organization-Id": organization,
      ...(credential ? { Authorization: `Bearer ${credential}` } : {}),
    },
  });
try {
  await sql.begin(async (tx) => {
    await tx`INSERT INTO users(id,email,name) VALUES(${user},${"bb-auth-" + user + "@example.invalid"},'Disposable browser auth'),(${otherUser},${"bb-auth-" + otherUser + "@example.invalid"},'Disposable browser auth')`;
    await tx`INSERT INTO organizations(id,name) VALUES(${org},'Disposable browser auth'),(${otherOrg},'Disposable browser auth')`;
    await tx`INSERT INTO organization_members(organization_id,user_id,role) VALUES(${org},${user},'owner'),(${org},${otherUser},'member'),(${otherOrg},${user},'owner')`;
    await tx`INSERT INTO sessions(user_id,token_hash,expires_at) VALUES(${user},${sha256(token)},clock_timestamp()+interval '10 minutes'),(${otherUser},${sha256(otherToken)},clock_timestamp()+interval '10 minutes')`;
    await tx`INSERT INTO agents(id,organization_id,owner_user_id,name) VALUES(${agent},${org},${user},'Disposable browser auth')`;
    await tx`INSERT INTO conversations(id,organization_id,agent_id,user_id) VALUES(${conversation},${org},${agent},${user})`;
    await tx`INSERT INTO coding_runs(id,organization_id,agent_id,conversation_id,user_id,status,runtime,persistent) VALUES(${run},${org},${agent},${conversation},${user},'running','legacy',false)`;
    await tx`INSERT INTO browser_sessions(id,organization_id,user_id,conversation_id,run_id,engine,status,lease_owner,lease_version,lease_expires_at,run_lease_version)
      VALUES(${session},${org},${user},${conversation},${run},'blood','closed','auth-fixture',1,clock_timestamp(),0)`;
    await tx`INSERT INTO browser_screenshots(id,organization_id,user_id,conversation_id,run_id,session_id,tool_call_id,storage_key,page_url,page_title,width,height,size_bytes)
      VALUES(${shot},${org},${user},${conversation},${run},${session},'auth-fixture',${key},'https://example.com/','Authorization fixture',1440,900,33)`;
  });
  const path = `/api/browser/screenshots/${shot}`;
  assert.equal((await request(path)).status, 401);
  assert.equal((await request(path, otherToken)).status, 404);
  assert.equal((await request(path, token, otherOrg)).status, 404);
  const listed = await request(`/api/browser/runs/${run}/screenshots`, token);
  assert.equal(listed.status, 200);
  const body = await listed.json();
  assert.equal(body.screenshots.length, 1);
  assert.ok(!JSON.stringify(body).includes("storage_key"));
  assert.deepEqual(
    (await (await request(`/api/browser/runs/${run}/screenshots`, otherToken)).json()).screenshots,
    [],
  );
  await sql`DELETE FROM organization_members WHERE organization_id=${org} AND user_id=${user}`;
  assert.equal((await request(path, token)).status, 403);
  await sql`INSERT INTO organization_members(organization_id,user_id,role) VALUES(${org},${user},'owner')`;
  await sql`DELETE FROM conversations WHERE id=${conversation}`;
  assert.equal((await request(path, token)).status, 404);
  console.log(
    "Screenshot auth smoke PASS: real local PostgreSQL + Hono middleware; unauthenticated401, wrong user/org404, revoked membership403, deleted chat404, owner metadata safe. Image bytes/storage not exercised.",
  );
} finally {
  await sql`DELETE FROM organizations WHERE id IN (${org},${otherOrg})`;
  await sql`DELETE FROM users WHERE id IN (${user},${otherUser})`;
  await sql`DELETE FROM browser_sessions WHERE id=${session}`;
  await sql`DELETE FROM browser_screenshot_cleanup WHERE storage_key=${key}`;
  await sql.end();
}
