import { sql } from "../db";

const terminalStatuses = ["completed", "failed", "cancelled"];

export type LegacyCleanupGate = {
  runtimeSchemaReady: boolean;
  activeLegacyRuns: number;
  legacyRecoveryCandidates: number;
  canRemoveLegacyRuntime: boolean;
  legacyDrainComplete: boolean;
  reason: string;
};

/**
 * Read-only gate for SDK-15. Cleanup must never infer safety from an empty
 * process queue alone: persisted legacy runs and paused/retry states are part
 * of the decision. The caller must still perform acceptance and rollback gates.
 */
export async function readLegacyCleanupGate(): Promise<LegacyCleanupGate> {
  const [schema] = await sql<{ ready: boolean }[]>`
    SELECT EXISTS (
      SELECT 1 FROM pg_attribute
      WHERE attrelid=to_regclass('coding_runs') AND attname='runtime'
        AND NOT attisdropped
    ) AS ready`;
  if (!schema?.ready) {
    // Before migration 018 every stored run belongs to legacy. Inspect it
    // without altering the database or pretending the migration has run.
    const [legacy] = await sql<any[]>`
      SELECT count(*) FILTER (WHERE status NOT IN ('completed','failed','cancelled'))::int AS active,
        count(*) FILTER (WHERE status IN ('retrying','waiting','waiting_input','paused'))::int AS recovery
      FROM coding_runs`;
    return {
      runtimeSchemaReady: false,
      activeLegacyRuns: Number(legacy.active),
      legacyRecoveryCandidates: Number(legacy.recovery),
      legacyDrainComplete: false,
      canRemoveLegacyRuntime: false,
      reason: "Runtime schema missing: review and deploy migration 018 and subsequent migrations before SDK rollout. All pre-migration runs are legacy.",
    };
  }
  const [row] = await sql<any[]>`
    SELECT
      count(*) FILTER (WHERE runtime='legacy' AND status <> ALL(${sql.array(terminalStatuses)}))::int AS active_legacy_runs,
      count(*) FILTER (
        WHERE runtime='legacy' AND status IN ('retrying','waiting','waiting_input','paused')
      )::int AS recovery_candidates
    FROM coding_runs`;
  const activeLegacyRuns = Number(row?.active_legacy_runs ?? 0);
  const legacyRecoveryCandidates = Number(row?.recovery_candidates ?? 0);
  const legacyDrainComplete = activeLegacyRuns === 0 && legacyRecoveryCandidates === 0;
  return {
    runtimeSchemaReady: true,
    activeLegacyRuns,
    legacyRecoveryCandidates,
    legacyDrainComplete,
    // Database counts alone cannot prove provider acceptance or rollback.
    canRemoveLegacyRuntime: false,
    reason: legacyDrainComplete
      ? "Legacy drain is complete; removal remains blocked pending documented acceptance and rollback approval."
      : "Keep legacy runtime: persisted legacy runs still require completion, recovery, or reconciliation.",
  };
}
