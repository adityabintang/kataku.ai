/** Local pilot exercises real engine/provider; writes only to the named pilot org. */
import assert from "node:assert/strict";
import { sql } from "../db";
import { config } from "../config";
import { agentRuntimeConfig, runtimeForOrganization } from "./config";

assert.ok(process.argv.includes("--run"), "Explicit --run required");
assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(new URL(config.databaseUrl).hostname));
const organizationId = "a5e4ad8a-8166-463b-9c05-4516380eee7d";
const configured = process.argv.includes("--configured");
const alreadyConfigured = agentRuntimeConfig.pilotOrganizationIds.has(organizationId);
try {
  const [agent] = await sql`SELECT a.* FROM agents a JOIN organizations o ON o.id=a.organization_id
    JOIN organization_members m ON m.organization_id=o.id AND m.user_id=a.owner_user_id AND m.role='owner'
    WHERE o.id=${organizationId} AND o.name='SDK Pilot' AND a.name='SDK Pilot Agent'`;
  assert.ok(agent, "Dedicated pilot agent is required");
  if (!configured) assert.equal(agentRuntimeConfig.runtime, "legacy", "Transient pilot mode requires legacy default; use --configured for deployed SDK");
  if (configured) assert.ok(alreadyConfigured, "Pilot must be enabled in server configuration");
  else agentRuntimeConfig.pilotOrganizationIds.add(organizationId);
  assert.equal(runtimeForOrganization(organizationId), "openai-agents");
  assert.equal(runtimeForOrganization(agent.id), agentRuntimeConfig.runtime);
  const { chatWithAgent } = await import("../engine");
  for (const scenario of [
    { mode: undefined, content: "Ini pengujian integrasi sintetis. Jawab tepat: SDK pilot conversation OK." },
    { mode: "plan" as const, content: "Ini pengujian sintetis. Gunakan save_document untuk membuat sdk-pilot-plan.md berisi rencana tiga langkah membuat halaman profil statis. Setelah tersimpan, jawab singkat." },
    { mode: "agent" as const, content: "Ini pengujian sintetis. Gunakan save_output_file untuk membuat sdk-pilot-result.txt dengan isi persis SDK pilot artifact OK. Jangan membuat workspace atau menjalankan command. Setelah tersimpan, jawab singkat." },
  ]) {
    const start = performance.now();
    const result = await chatWithAgent({ orgId: organizationId, userId: agent.owner_user_id,
      agent, content: scenario.content, source: "dashboard", channelRole: "owner",
      mode: scenario.mode, signal: AbortSignal.timeout(90_000) });
    const [run] = await sql`SELECT id,runtime,status,total_tokens,rounds FROM coding_runs
      WHERE conversation_id=${result.conversation.id} AND organization_id=${organizationId}
      ORDER BY created_at DESC LIMIT 1`;
    assert.equal(run?.runtime, "openai-agents");
    assert.equal(run?.status, "completed");
    assert.ok(result.message.content.trim());
    console.log(JSON.stringify({ scenario: scenario.mode ?? "conversation", durationMs: performance.now()-start,
      runId: run!.id, runtime: run!.runtime, status: run!.status, totalTokens: run!.total_tokens,
      rounds: run!.rounds, conversationId: result.conversation.id }));
  }
} finally {
  if (!alreadyConfigured) agentRuntimeConfig.pilotOrganizationIds.delete(organizationId);
  await sql.end();
}
