import { sql, withTenant } from "../db";
import { RunRecoveryPause } from "../agent-runtime/decisions";
import type { ProjectScope } from "./projects";
import type { describeChanges } from "./changes";
import { managedApproval } from "./approval-scope";

export interface ApprovalExecutionLease extends ProjectScope {
  id: string;
  runId: string | null;
  owner: string;
  version: number;
}

export const uncertainApprovalMessage =
  "Hasil operasi persetujuan belum dapat dipastikan karena eksekusi terputus atau kepemilikannya kedaluwarsa. Periksa perubahan workspace atau hasil perintah sebelum melanjutkan; operasi tidak akan diulang otomatis.";

export function approvalExecutionLease(a: any): ApprovalExecutionLease {
  if (typeof a.execution_owner !== "string" || !Number.isSafeInteger(Number(a.execution_version))) {
    throw new RunRecoveryPause(
      "operation_mismatch",
      "Approval execution has no valid ownership identity.",
    );
  }
  return {
    id: a.id,
    orgId: a.organization_id,
    userId: a.user_id,
    conversationId: a.conversation_id,
    runId: a.run_id ?? null,
    owner: a.execution_owner,
    version: Number(a.execution_version),
  };
}

/** A lost or stopped execution never regains ownership by merely renewing late. */
export async function renewApprovalExecution(lease: ApprovalExecutionLease, milliseconds: number) {
  return withTenant(lease.orgId, lease.userId, async (db) => {
    const [renewed] =
      await db`UPDATE shell_approvals a SET execution_expires_at=clock_timestamp()+${milliseconds} * interval '1 millisecond'
      WHERE a.id=${lease.id} AND a.organization_id=${lease.orgId} AND a.user_id=${lease.userId}
        AND a.conversation_id=${lease.conversationId} AND ${managedApproval(db, "a")} AND a.status='approved' AND a.execution_uncertain=true
        AND a.execution_owner=${lease.owner} AND a.execution_version=${lease.version} AND a.execution_expires_at>clock_timestamp()
        AND a.execution_stop_requested_at IS NULL
        AND EXISTS(SELECT 1 FROM agents agent JOIN organization_members member
          ON member.organization_id=agent.organization_id AND member.user_id=a.user_id
          WHERE agent.id=a.agent_id AND agent.organization_id=a.organization_id AND agent.owner_user_id=a.user_id
            AND (a.kind='shell' OR agent.model_config->'codingTools'='true'::jsonb))
        AND (a.run_id IS NULL OR EXISTS(SELECT 1 FROM coding_runs r WHERE r.id=a.run_id AND r.organization_id=${lease.orgId}
          AND r.user_id=${lease.userId} AND r.conversation_id=${lease.conversationId} AND r.agent_id=a.agent_id
          AND r.status='waiting' AND r.stop_requested_at IS NULL))
      RETURNING a.id`;
    return Boolean(renewed);
  });
}

export async function assertApprovalExecution(lease: ApprovalExecutionLease) {
  const owned = await withTenant(lease.orgId, lease.userId, async (db) => {
    const [row] = await db`SELECT a.id FROM shell_approvals a WHERE a.id=${lease.id}
      AND a.organization_id=${lease.orgId} AND a.user_id=${lease.userId} AND a.conversation_id=${lease.conversationId}
      AND ${managedApproval(db, "a")} AND a.status='approved' AND a.execution_owner=${lease.owner} AND a.execution_version=${lease.version}
      AND a.execution_expires_at>clock_timestamp() AND a.execution_uncertain=true AND a.execution_stop_requested_at IS NULL
      AND EXISTS(SELECT 1 FROM agents agent JOIN organization_members member
        ON member.organization_id=agent.organization_id AND member.user_id=a.user_id
        WHERE agent.id=a.agent_id AND agent.organization_id=a.organization_id AND agent.owner_user_id=a.user_id
          AND (a.kind='shell' OR agent.model_config->'codingTools'='true'::jsonb))
      AND (a.run_id IS NULL OR EXISTS(SELECT 1 FROM coding_runs r WHERE r.id=a.run_id AND r.organization_id=${lease.orgId}
        AND r.user_id=${lease.userId} AND r.conversation_id=${lease.conversationId} AND r.agent_id=a.agent_id
        AND r.status='waiting' AND r.stop_requested_at IS NULL))`;
    return Boolean(row);
  });
  if (!owned)
    throw new RunRecoveryPause(
      "lease_lost",
      "Approval execution ownership was lost before dispatch.",
    );
}

async function lockScope(db: typeof sql, scope: ProjectScope) {
  await db`SELECT pg_advisory_xact_lock(hashtextextended(${scope.conversationId},0))`;
  const [conversation] = await db`SELECT id FROM conversations WHERE id=${scope.conversationId}
    AND organization_id=${scope.orgId} AND user_id=${scope.userId} FOR UPDATE`;
  return Boolean(conversation);
}

async function pauseRun(
  db: typeof sql,
  scope: ProjectScope,
  runId: string | null,
  approvalId: string,
) {
  const paused = runId
    ? await db`UPDATE coding_runs SET status='paused',completion_reason='operation_uncertain',failure_code='operation_uncertain',error=${uncertainApprovalMessage},
    stop_requested_at=CASE WHEN status='running' THEN COALESCE(stop_requested_at,now()) ELSE stop_requested_at END,
    lease_owner=NULL,lease_expires_at=NULL,lease_version=lease_version+1,completed_at=NULL,updated_at=now()
    WHERE id=${runId} AND organization_id=${scope.orgId} AND user_id=${scope.userId} AND conversation_id=${scope.conversationId}
      AND status IN ('waiting','paused','running','queued','retrying') RETURNING id`
    : [];
  await db`INSERT INTO coding_run_events(conversation_id,organization_id,user_id,run_id,kind,payload)
    VALUES(${scope.conversationId},${scope.orgId},${scope.userId},${runId},'approval.uncertain',${db.json({ approvalId, reason: "operation_uncertain", message: uncertainApprovalMessage })})`;
  if (paused.length)
    await db`INSERT INTO coding_run_events(conversation_id,organization_id,user_id,run_id,kind,payload)
    VALUES(${scope.conversationId},${scope.orgId},${scope.userId},${runId},'run.paused',${db.json({ approvalId, reason: "operation_uncertain" })})`;
}

/** Downgrading the same claimed execution is safe even after expiry; certifying a result is not. */
export async function markApprovalExecutionUncertain(lease: ApprovalExecutionLease) {
  return withTenant(lease.orgId, lease.userId, async (db) => {
    if (!(await lockScope(db, lease))) return false;
    if (lease.runId)
      await db`SELECT id FROM coding_runs WHERE id=${lease.runId}
      AND organization_id=${lease.orgId} AND user_id=${lease.userId} AND conversation_id=${lease.conversationId} FOR NO KEY UPDATE`;
    const [changed] =
      await db`UPDATE shell_approvals SET status='failed',execution_uncertain=true,error=${uncertainApprovalMessage},
      execution_owner=NULL,execution_expires_at=NULL,execution_version=execution_version+1
      WHERE id=${lease.id} AND organization_id=${lease.orgId} AND user_id=${lease.userId} AND conversation_id=${lease.conversationId}
        AND status='approved' AND ${managedApproval(db)} AND execution_owner=${lease.owner} AND execution_version=${lease.version}
      RETURNING run_id`;
    if (!changed) return false;
    await pauseRun(db, lease, changed.run_id, lease.id);
    return true;
  });
}

/** A known no-effect patch conflict can request a new review while the same execution still owns it. */
export async function resetApprovalAfterConflict(
  lease: ApprovalExecutionLease,
  patch: ReturnType<typeof describeChanges>,
) {
  return withTenant(lease.orgId, lease.userId, async (db) => {
    if (!(await lockScope(db, lease))) return false;
    if (lease.runId) {
      const [run] =
        await db`SELECT id FROM coding_runs WHERE id=${lease.runId} AND organization_id=${lease.orgId}
        AND user_id=${lease.userId} AND conversation_id=${lease.conversationId} AND status='waiting' AND stop_requested_at IS NULL FOR NO KEY UPDATE`;
      if (!run) return false;
    }
    const [changed] =
      await db`UPDATE shell_approvals SET status='pending',decided_at=NULL,execution_uncertain=false,base_version=${patch.version},
      execution_owner=NULL,execution_expires_at=NULL,execution_version=execution_version+1
      WHERE id=${lease.id} AND organization_id=${lease.orgId} AND user_id=${lease.userId} AND conversation_id=${lease.conversationId}
        AND kind='coding' AND status='approved' AND execution_owner=${lease.owner} AND execution_version=${lease.version}
        AND execution_expires_at>clock_timestamp() AND execution_stop_requested_at IS NULL RETURNING id`;
    if (!changed) return false;
    if (patch.changes.length) {
      await db`INSERT INTO coding_file_changes(conversation_id,organization_id,user_id,run_id,approval_id,stage,changes)
        VALUES(${lease.conversationId},${lease.orgId},${lease.userId},${lease.runId},${lease.id},'proposed',${db.json(patch.changes)})`;
      await db`INSERT INTO coding_run_events(conversation_id,organization_id,user_id,run_id,kind,payload)
        VALUES(${lease.conversationId},${lease.orgId},${lease.userId},${lease.runId},'diff.proposed',${db.json({ changes: patch.changes, approval: lease.id })})`;
    }
    return true;
  });
}

/** Preserve uncertainty and fence the old process. This never invokes any workspace operation. */
export async function recoverExpiredApprovalExecutions(scope: ProjectScope) {
  return withTenant(scope.orgId, scope.userId, async (db) => {
    if (!(await lockScope(db, scope))) return;
    const expired = await db`SELECT id,run_id,execution_owner,execution_version FROM shell_approvals
      WHERE organization_id=${scope.orgId} AND user_id=${scope.userId} AND conversation_id=${scope.conversationId}
        AND ${managedApproval(db)} AND status='approved' AND (execution_expires_at<=clock_timestamp() OR execution_expires_at IS NULL) ORDER BY created_at,id LIMIT 50`;
    for (const candidate of expired) {
      if (candidate.run_id)
        await db`SELECT id FROM coding_runs WHERE id=${candidate.run_id}
        AND organization_id=${scope.orgId} AND user_id=${scope.userId} AND conversation_id=${scope.conversationId} FOR NO KEY UPDATE`;
      const [changed] =
        await db`UPDATE shell_approvals SET status='failed',execution_uncertain=true,error=${uncertainApprovalMessage},
        execution_owner=NULL,execution_expires_at=NULL,execution_version=execution_version+1
        WHERE id=${candidate.id} AND organization_id=${scope.orgId} AND user_id=${scope.userId}
          AND status='approved' AND ${managedApproval(db)} AND conversation_id=${scope.conversationId}
          AND execution_owner IS NOT DISTINCT FROM ${candidate.execution_owner}::text AND execution_version=${candidate.execution_version}
          AND (execution_expires_at<=clock_timestamp() OR execution_expires_at IS NULL) RETURNING run_id`;
      if (changed) await pauseRun(db, scope, changed.run_id, candidate.id);
    }
  });
}

export async function recoverPendingApprovalExecutions() {
  const scopes =
    await sql`SELECT DISTINCT organization_id,user_id,conversation_id FROM shell_approvals
    WHERE ${managedApproval(sql)} AND status='approved' AND (execution_expires_at<=clock_timestamp() OR execution_expires_at IS NULL) LIMIT 25`;
  for (const row of scopes)
    await recoverExpiredApprovalExecutions({
      orgId: row.organization_id,
      userId: row.user_id,
      conversationId: row.conversation_id,
    });
}
