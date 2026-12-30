/** Explicit local pilot setup; preserves all source organization configuration. */
import assert from "node:assert/strict";
import { sql } from "../db";
import { config } from "../config";

assert.ok(process.argv.includes("--apply"), "Pass --apply to create the local pilot");
const sourceId = process.argv[2];
assert.match(sourceId ?? "", /^[a-f0-9-]{36}$/);
assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(new URL(config.databaseUrl).hostname));
try {
  const result = await sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended('kataku-local-sdk-pilot',0))`;
    const [source] = await tx`SELECT a.* FROM agents a JOIN organization_members m
      ON m.organization_id=a.organization_id AND m.user_id=a.owner_user_id AND m.role='owner'
      WHERE a.id=${sourceId} AND a.model_config->>'provider'='custom' FOR SHARE OF a`;
    assert.ok(source, "Source custom agent with an owner membership is required");
    const [credential] = await tx`SELECT encrypted_key FROM llm_credentials
      WHERE organization_id=${source.organization_id} AND provider='custom'
        AND (agent_id=${source.id} OR agent_id IS NULL)
      ORDER BY (agent_id IS NULL),created_at DESC LIMIT 1`;
    assert.ok(credential, "Configured source credential is required");
    const existing = await tx`SELECT o.id FROM organizations o WHERE o.name='SDK Pilot'`;
    assert.equal(existing.length, 0, "SDK Pilot already exists; inspect it rather than creating a duplicate");
    const [org] = await tx`INSERT INTO organizations(name) VALUES('SDK Pilot') RETURNING id`;
    await tx`INSERT INTO organization_members(organization_id,user_id,role)
      VALUES(${org!.id},${source.owner_user_id},'owner')`;
    const [agent] = await tx`INSERT INTO agents(organization_id,owner_user_id,name,model_config)
      VALUES(${org!.id},${source.owner_user_id},'SDK Pilot Agent',${tx.json(source.model_config)}) RETURNING id`;
    // Copy ciphertext for the same owner's isolated pilot. Never decrypt/log keys.
    await tx`INSERT INTO llm_credentials(organization_id,agent_id,provider,encrypted_key)
      VALUES(${org!.id},${agent!.id},'custom',${credential.encrypted_key})`;
    return { organizationId: org!.id, organizationName: "SDK Pilot", agentId: agent!.id,
      ownerUserId: source.owner_user_id, sourceOrganizationModified: false,
      runtimeConfigurationChanged: false };
  });
  console.log(JSON.stringify(result));
} finally {
  await sql.end();
}
