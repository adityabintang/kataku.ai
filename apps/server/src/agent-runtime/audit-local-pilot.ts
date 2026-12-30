/** Read-only evidence for the authorized local pilot; never prints prompts or credentials. */
import assert from "node:assert/strict";
import { sql } from "../db";
import { config } from "../config";

const organizationId = "a5e4ad8a-8166-463b-9c05-4516380eee7d";
const expectedRuns = [
  "9702d118-9c5e-45ff-9e64-f363655aefe8",
  "a9fe5c68-ba11-43b6-bb74-500b627308a4",
  "97ac95b3-3845-4d1e-b44e-e72454d8b452",
];

try {
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(new URL(config.databaseUrl).hostname));
  const snapshot = await sql.begin(async (tx) => {
    await tx`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY`;
    const [org] = await tx`SELECT id FROM organizations WHERE id=${organizationId} AND name='SDK Pilot'`;
    assert.ok(org, "Authorized local pilot organization is required");
    const runs = await tx`SELECT r.id,r.runtime,r.status,r.total_tokens,r.rounds,
      coalesce((SELECT m.content LIKE 'SDK paired benchmark %' FROM messages m WHERE m.id=r.prompt_message_id),false) AS paired_benchmark,
      r.assistant_message_id IS NOT NULL AS has_final_message,
      (SELECT count(*)::int FROM agent_model_requests q WHERE q.run_id=r.id) AS requests,
      (SELECT coalesce(sum(q.total_tokens),0)::text FROM agent_model_requests q WHERE q.run_id=r.id) AS request_tokens,
      (SELECT count(*)::int FROM agent_model_requests q WHERE q.run_id=r.id AND
        (q.usage_source IS DISTINCT FROM 'provider' OR q.total_tokens IS NULL OR q.error_code IS NOT NULL)) AS accounting_issues,
      (SELECT count(*)::int FROM agent_tool_executions t WHERE t.run_id=r.id) AS tools,
      (SELECT count(*)::int FROM agent_tool_executions t WHERE t.run_id=r.id AND t.status<>'completed') AS incomplete_tools,
      (SELECT count(*)::int FROM agent_run_decisions d WHERE d.run_id=r.id AND d.status<>'completed') AS pending_decisions,
      (SELECT count(*)::int FROM agent_model_requests q WHERE q.run_id=r.id AND
        (q.organization_id<>r.organization_id OR q.user_id<>r.user_id)) AS request_scope_issues,
      (SELECT count(*)::int FROM agent_tool_executions t WHERE t.run_id=r.id AND
        (t.organization_id<>r.organization_id OR t.user_id<>r.user_id)) AS tool_scope_issues
      FROM coding_runs r WHERE r.organization_id=${organizationId} ORDER BY r.created_at`;
    const artifacts = await tx`SELECT a.name,v.version,v.bytes,
      a.source_key IN ('document:c667b2d2-ee54-40db-8920-f19da48cb0fa:sdk-pilot-plan.md',
        'file:c667b2d2-ee54-40db-8920-f19da48cb0fa:sdk-pilot-result.txt') AS initial_artifact,
      CASE WHEN a.name='sdk-pilot-result.txt' THEN v.content='SDK pilot artifact OK' ELSE length(v.content)>0 END AS content_valid
      FROM chat_artifacts a JOIN chat_artifact_revisions v ON v.artifact_id=a.id
      WHERE a.organization_id=${organizationId} ORDER BY a.name,v.version`;
    return { observedAt: new Date().toISOString(), organizationId, runs, artifacts };
  });
  console.log(JSON.stringify(snapshot, null, 2));
  for (const id of expectedRuns) assert.ok(snapshot.runs.some(r => r.id===id), `Missing initial pilot run ${id}`);
  for (const run of snapshot.runs) {
    if (run.runtime==="legacy") assert.equal(run.paired_benchmark, true, "Legacy is allowed only for explicit paired benchmark controls");
    else assert.equal(run.runtime, "openai-agents");
    assert.equal(run.status, "completed");
    assert.equal(run.has_final_message, true);
    assert.ok(run.requests>0);
    assert.equal(BigInt(run.total_tokens), BigInt(run.request_tokens), "Run/request token totals differ");
    for (const key of ["accounting_issues", "incomplete_tools", "pending_decisions", "request_scope_issues", "tool_scope_issues"]) {
      assert.equal(run[key], 0, `${run.id}: ${key}`);
    }
  }
  for (const name of ["sdk-pilot-plan.md", "sdk-pilot-result.txt"]) {
    const versions = snapshot.artifacts.filter(a => a.name===name && a.initial_artifact);
    assert.equal(versions.length, 1, `${name}: unexpected artifact revisions`);
    assert.equal(versions[0]!.version, 1);
    assert.equal(versions[0]!.content_valid, true);
  }
  console.log("Local pilot ledger/accounting/artifact audit passed");
} finally {
  await sql.end();
}
