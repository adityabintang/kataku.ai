import { sql } from "../db";

/** Operator-only aggregate report. Never expose this across tenants as an HTTP endpoint. */
export async function readRuntimeMetrics(hours = 24) {
  if (!Number.isInteger(hours) || hours < 1 || hours > 168)
    throw new Error("Metrics window must be an integer between 1 and 168 hours");
  return sql.begin(async (tx) => {
    await tx`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY`;
    const [schema] = await tx<{ ready: boolean }[]>`
      SELECT count(*)=3 AS ready FROM pg_attribute WHERE NOT attisdropped AND
        ((attrelid=to_regclass('coding_runs') AND attname IN ('runtime','provider_retry_count'))
          OR (attrelid=to_regclass('shell_approvals') AND attname='execution_uncertain'))`;
    if (!schema?.ready) return { ready: false as const, reason: "runtime_schema_missing" };
    const runs = await tx`
      SELECT runtime,status,count(*)::int AS runs,
        sum(provider_retry_count)::bigint AS provider_retries,
        sum(recovery_count)::bigint AS recoveries,
        count(*) FILTER (WHERE status='running' AND lease_expires_at<clock_timestamp())::int AS expired_leases
      FROM coding_runs
      WHERE created_at>=now()-${hours} * interval '1 hour'
        OR status NOT IN ('completed','failed','cancelled')
      GROUP BY runtime,status ORDER BY runtime,status`;
    const requests = await tx`
      SELECT r.runtime,m.provider,m.model,m.request_kind AS phase,
        count(*)::int AS requests,
        count(*) FILTER (WHERE m.error_code IS NOT NULL)::int AS recorded_errors,
        count(*) FILTER (WHERE m.total_tokens IS NULL)::int AS missing_usage,
        count(*) FILTER (WHERE m.usage_source='estimated')::int AS estimated_usage,
        sum(m.total_tokens)::bigint AS reported_tokens,
        sum(m.tool_count)::bigint AS tool_calls,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY m.duration_ms) AS p50_ms,
        percentile_cont(0.95) WITHIN GROUP (ORDER BY m.duration_ms) AS p95_ms
      FROM agent_model_requests m JOIN coding_runs r ON r.id=m.run_id
        AND r.organization_id=m.organization_id AND r.user_id=m.user_id
      WHERE m.created_at>=now()-${hours} * interval '1 hour'
      GROUP BY r.runtime,m.provider,m.model,m.request_kind
      ORDER BY r.runtime,m.provider,m.model,m.request_kind`;
    const reconciliation = await tx`
      SELECT r.runtime,count(*)::int AS uncertain_approvals
      FROM shell_approvals a JOIN coding_runs r ON r.id=a.run_id
        AND r.organization_id=a.organization_id AND r.user_id=a.user_id
        AND r.agent_id=a.agent_id AND r.conversation_id=a.conversation_id
      WHERE a.execution_uncertain=true GROUP BY r.runtime ORDER BY r.runtime`;
    return { ready: true as const, hours, runs, requests, reconciliation,
      checkpointFailures: null,
      limitations: ["Request errors reflect persisted records, not every failed provider attempt",
        "Dedicated checkpoint failure telemetry is not yet persisted",
        "Run cohorts include recent creations and all unresolved runs; requests use the time window",
        "All rows visible to the operator database role; not a tenant API"] };
  });
}
