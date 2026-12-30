/** Read-only deployment inventory. Structural checks do not certify effective authorization. */
import { sql } from "../db";

const requirements = [
  { migration: "018", table: "coding_runs", column: "runtime" },
  { migration: "019", table: "agent_run_decisions", column: "encrypted_decision" },
  { migration: "019", table: "agent_model_requests", column: "decision_id" },
  { migration: "020", table: "agent_operation_receipts", column: "encrypted_receipt" },
  { migration: "020", table: "shell_approvals", column: "execution_uncertain" },
  { migration: "021", table: "coding_approval_results", column: "finalized_at" },
  { migration: "022", table: "agent_project_migrations", column: "encrypted_state" },
  { migration: "023", table: "shell_approvals", column: "execution_owner" },
  { migration: "023", table: "shell_approvals", column: "execution_version" },
  { migration: "023", table: "shell_approvals", column: "execution_expires_at" },
  { migration: "023", table: "shell_approvals", column: "execution_stop_requested_at" },
  { migration: "024", table: "coding_runs", column: "provider_retry_count" },
  { migration: "025", table: "telegram_run_replies", column: "status" },
];

try {
  const snapshot = await sql.begin(async (tx) => {
    await tx`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY`;
    const observed = [];
    for (const requirement of requirements) {
      const [row] = await tx<{ present: boolean }[]>`
        SELECT EXISTS (SELECT 1 FROM pg_attribute
          WHERE attrelid=to_regclass(${requirement.table})
            AND attname=${requirement.column} AND NOT attisdropped) AS present`;
      observed.push({ ...requirement, present: row.present });
    }
    const rls = [];
    for (const table of ["agent_run_decisions", "agent_operation_receipts", "coding_approval_results", "agent_project_migrations", "telegram_run_replies"]) {
      const [row] = await tx<{ enabled: boolean; tenant_policy: boolean }[]>`
        SELECT COALESCE((SELECT relrowsecurity FROM pg_class WHERE oid=to_regclass(${table})),false) AS enabled,
          EXISTS(SELECT 1 FROM pg_policy WHERE polrelid=to_regclass(${table})
            AND polname='tenant_isolation' AND polcmd='*' AND polqual IS NOT NULL
            AND polwithcheck IS NOT NULL) AS tenant_policy`;
      rls.push({ table, enabled: row.enabled, tenantPolicy: row.tenant_policy });
    }
    const indexes = [];
    for (const name of ["agent_run_decisions_pending_idx", "agent_model_requests_decision_idx",
      "agent_tool_executions_call_idx", "agent_operation_receipts_run_idx", "coding_approval_results_pending_idx",
      "agent_project_migrations_scope_idx", "coding_approval_execution_expiry_idx", "telegram_run_replies_pending_idx"]) {
      const [row] = await tx<{ ready: boolean }[]>`
        SELECT EXISTS(SELECT 1 FROM pg_index WHERE indexrelid=to_regclass(${name})
          AND indisvalid AND indisready) AS ready`;
      indexes.push({ name, ready: row.ready });
    }
    return { checks: observed, rls, indexes };
  });
  const { checks, rls, indexes } = snapshot;
  const missing = checks.filter((check) => !check.present);
  const securityMetadataPresent = rls.every((row) => row.enabled && row.tenantPolicy);
  const indexesReady = indexes.every((row) => row.ready);
  console.log(JSON.stringify({
    observedAt: new Date().toISOString(),
    metadataPresent: missing.length === 0,
    missingMigrations: [...new Set(missing.map((check) => check.migration))],
    checks,
    securityMetadataPresent, indexesReady, rls, indexes,
    scope: "Structural metadata only: does not certify policy predicates, database role bypass, full index definitions or functional tenant isolation.",
  }, null, 2));
  if (missing.length || !securityMetadataPresent || !indexesReady) process.exitCode = 2;
} finally {
  await sql.end();
}
