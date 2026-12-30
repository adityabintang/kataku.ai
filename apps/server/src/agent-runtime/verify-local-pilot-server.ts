/** Verify the actual local HTTP server + worker after applying pilot configuration. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { sql } from "../db";
import { config } from "../config";
import { sha256 } from "../crypto";
import { agentRuntimeConfig, runtimeForOrganization } from "./config";

const sdkDefault = process.argv.includes("--sdk-default");
const pilotOrgId = "a5e4ad8a-8166-463b-9c05-4516380eee7d";
const orgId = sdkDefault ? "20a07e68-bb59-4e96-8b29-a81c869d0523" : pilotOrgId;
const agentId = sdkDefault ? "30eea1f6-4ea7-42d7-8fb8-5c76f05c3033" : "76c9b9a8-0a99-411e-87fb-b5aa09491ade";
const token = randomUUID()+randomUUID();
const tokenHash = sha256(token);
try {
  assert.ok(process.argv.includes("--run"), "Explicit --run required");
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(new URL(config.databaseUrl).hostname));
  assert.equal(agentRuntimeConfig.runtime, sdkDefault ? "openai-agents" : "legacy");
  if (sdkDefault) assert.ok(!agentRuntimeConfig.pilotOrganizationIds.has(orgId), "Default verification must use a nonpilot organization");
  else assert.deepEqual([...agentRuntimeConfig.pilotOrganizationIds], [orgId]);
  const organizations = await sql`SELECT id FROM organizations`;
  for (const org of organizations) assert.equal(runtimeForOrganization(org.id), sdkDefault || org.id===pilotOrgId ? "openai-agents" : "legacy");
  const [agent] = await sql`SELECT a.id,a.owner_user_id FROM agents a JOIN organizations o ON o.id=a.organization_id
    JOIN organization_members m ON m.organization_id=o.id AND m.user_id=a.owner_user_id
    WHERE o.id=${orgId} AND a.id=${agentId} AND m.role='owner'`;
  assert.ok(agent);
  await sql`INSERT INTO sessions(user_id,token_hash,expires_at)
    VALUES(${agent.owner_user_id},${tokenHash},now()+interval '5 minutes')`;
  const marker = `Local SDK Pilot server verification ${randomUUID()}. Jawab singkat: SDK pilot server OK. Jangan gunakan tool.`;
  const response = await fetch(`http://127.0.0.1:${config.port}/api/chat`, {
    method: "POST", headers: { "Content-Type": "application/json", "Authorization": `Bearer ${token}`, "X-Organization-Id": orgId },
    body: JSON.stringify({ agentId: agent.id, content: marker, mode: "plan" }),
    signal: AbortSignal.timeout(120_000),
  });
  assert.ok(response.ok, `Local server returned HTTP ${response.status}`);
  // Do not print response text: it can contain model/user data.
  await response.arrayBuffer();
  let completed = false;
  for (let attempt=0; attempt<90; attempt++) {
    const runs = await sql`SELECT r.id,r.runtime,r.status,r.persistent,r.assistant_message_id IS NOT NULL AS has_final_message
      FROM coding_runs r JOIN messages m ON m.id=r.prompt_message_id AND m.conversation_id=r.conversation_id
      WHERE r.organization_id=${orgId} AND r.user_id=${agent.owner_user_id} AND r.agent_id=${agent.id} AND m.content=${marker}`;
    assert.ok(runs.length<=1, "HTTP request must not create duplicate runs");
    if (runs.length) {
      const run = runs[0]!;
      assert.equal(run.runtime, "openai-agents", "Running server has not loaded pilot configuration");
      assert.equal(run.persistent, true, "Plan must dispatch through the persistent worker");
      assert.ok(!["failed", "cancelled", "paused"].includes(run.status), `Pilot stopped: ${run.status}`);
      if (run.status==="completed") {
        assert.equal(run.has_final_message, true);
        console.log(JSON.stringify({ httpStatus: response.status, ...run,
          sdkDefault, organizationsResolvingExpectedRuntime: organizations.length }));
        completed = true;
        break;
      }
    }
    await Bun.sleep(1000);
  }
  assert.ok(completed, "Pilot worker did not complete within observation window; inspect the existing run before retrying");
} finally {
  await sql`DELETE FROM sessions WHERE token_hash=${tokenHash}`;
  await sql.end();
}
