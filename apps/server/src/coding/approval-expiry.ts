import { sql, withTenant } from "../db";
import type { ProjectScope } from "./projects";

/** Review expiry can never overwrite an approval already claimed for execution. */
export async function expireApprovalReviews(scope: ProjectScope) {
  await withTenant(scope.orgId, scope.userId, async (db) => {
    await db`SELECT pg_advisory_xact_lock(hashtextextended(${scope.conversationId},0))`;
    const [conversation] = await db`SELECT id FROM conversations WHERE id=${scope.conversationId}
      AND organization_id=${scope.orgId} AND user_id=${scope.userId} FOR UPDATE`;
    if (!conversation) return;
    await db`SELECT id FROM coding_runs WHERE conversation_id=${scope.conversationId}
      AND organization_id=${scope.orgId} AND user_id=${scope.userId} AND status='waiting' FOR UPDATE`;
    const expired =
      await db`UPDATE shell_approvals SET status='expired',decided_at=clock_timestamp()
      WHERE conversation_id=${scope.conversationId} AND organization_id=${scope.orgId} AND user_id=${scope.userId}
        AND status='pending' AND expires_at<=clock_timestamp() RETURNING id,run_id`;
    for (const row of expired)
      await db`INSERT INTO coding_run_events(conversation_id,organization_id,user_id,run_id,kind,payload)
      VALUES(${scope.conversationId},${scope.orgId},${scope.userId},${row.run_id},'approval.expired',${db.json({ approvalId: row.id })})`;
    const cancelled =
      await db`UPDATE coding_runs r SET status='cancelled',continuation=NULL,completed_at=clock_timestamp(),updated_at=now(),
      completion_reason='approval_expired',stop_requested_at=COALESCE(stop_requested_at,clock_timestamp()),
      lease_owner=NULL,lease_expires_at=NULL,lease_version=lease_version+1,retry_at=NULL
      WHERE r.conversation_id=${scope.conversationId} AND r.organization_id=${scope.orgId} AND r.user_id=${scope.userId} AND r.status='waiting'
        AND NOT EXISTS(SELECT 1 FROM shell_approvals a WHERE a.run_id=r.id AND a.status IN ('pending','approved'))
        AND EXISTS(SELECT 1 FROM shell_approvals a WHERE a.run_id=r.id AND a.status='expired') RETURNING id`;
    for (const row of cancelled)
      await db`INSERT INTO coding_run_events(conversation_id,organization_id,user_id,run_id,kind,payload)
      VALUES(${scope.conversationId},${scope.orgId},${scope.userId},${row.id},'run.cancelled',${db.json({ reason: "approval_expired" })})`;
  });
}

export async function recoverExpiredApprovalReviews() {
  const scopes =
    await sql`SELECT organization_id,user_id,conversation_id FROM shell_approvals
    WHERE status='pending' AND expires_at<=clock_timestamp()
    UNION
    SELECT r.organization_id,r.user_id,r.conversation_id FROM coding_runs r
    WHERE r.status='waiting'
      AND EXISTS(SELECT 1 FROM shell_approvals a WHERE a.run_id=r.id AND a.status='expired')
      AND NOT EXISTS(SELECT 1 FROM shell_approvals a WHERE a.run_id=r.id AND a.status IN ('pending','approved'))
    LIMIT 25`;
  for (const row of scopes)
    await expireApprovalReviews({
      orgId: row.organization_id,
      userId: row.user_id,
      conversationId: row.conversation_id,
    });
}
