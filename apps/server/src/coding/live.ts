import { redactRunText } from "./agent-run";
import { sql } from "../db";
import type { ProjectScope } from "./projects";
import { sanitizeOutput } from "./workspace";
import type { Change } from "./changes";
import type { ApprovalExecutionLease } from "./approval-execution";
import { RunRecoveryPause, type RunOperationOwner } from "../agent-runtime/decisions";
import { managedApproval } from "./approval-scope";

export type LiveScope = ProjectScope & {
  runId?: string | null;
  approvalExecution?: Pick<ApprovalExecutionLease, "id" | "owner" | "version">;
  runOwnership?: RunOperationOwner;
};

// Accept both postgres.js root and transaction clients passed by sql.begin().
async function lockPublicationOwner(tx: any, s: LiveScope, terminalStatus?: string) {
  await tx`SELECT pg_advisory_xact_lock(hashtextextended(${s.conversationId},0))`;
  const o = s.runOwnership;
  if (o) {
    if (
      o.id !== s.runId ||
      o.organizationId !== s.orgId ||
      o.userId !== s.userId ||
      o.conversationId !== s.conversationId
    )
      return false;
    const [run] = await tx`SELECT id FROM coding_runs WHERE id=${o.id}
      AND organization_id=${o.organizationId} AND user_id=${o.userId}
      AND agent_id=${o.agentId} AND conversation_id=${o.conversationId} AND runtime=${o.runtime}
      AND (status='running' OR status=${terminalStatus ?? "running"}) AND stop_requested_at IS NULL
      AND lease_version=${o.leaseVersion}
      AND ((${o.leaseOwner}::text IS NOT NULL AND lease_owner=${o.leaseOwner} AND lease_expires_at>clock_timestamp())
        OR (${o.leaseOwner}::text IS NULL AND lease_owner IS NULL AND persistent=false)) FOR SHARE`;
    if (!run) return false;
  }
  const lease = s.approvalExecution;
  if (lease) {
    const [approval] = await tx`SELECT a.id FROM shell_approvals a WHERE a.id=${lease.id}
      AND a.organization_id=${s.orgId} AND a.user_id=${s.userId} AND a.conversation_id=${s.conversationId}
      AND ${managedApproval(tx, "a")} AND a.status='approved' AND a.execution_owner=${lease.owner} AND a.execution_version=${lease.version}
      AND a.execution_expires_at>clock_timestamp() AND a.execution_stop_requested_at IS NULL FOR SHARE`;
    if (!approval) return false;
  }
  return true;
}

export async function publish(s: LiveScope, kind: string, payload: object = {}) {
  return sql.begin(async (tx) => {
    const terminalStatus = /^run\.(completed|failed|paused|waiting|waiting_input|cancelled)$/.exec(
      kind,
    )?.[1];
    if (!(await lockPublicationOwner(tx, s, terminalStatus))) return;
    await tx`INSERT INTO coding_run_events(conversation_id,organization_id,user_id,run_id,kind,payload)
      VALUES(${s.conversationId},${s.orgId},${s.userId},${s.runId ?? null},${kind},${tx.json(JSON.parse(JSON.stringify(payload)))})`;
  });
}

export async function saveChanges(
  s: LiveScope,
  changes: Change[],
  approval: string | null,
  stage: "proposed" | "applied",
) {
  if (!changes.length) return;
  await sql.begin(async (tx) => {
    if (!(await lockPublicationOwner(tx, s)))
      throw new RunRecoveryPause(
        "lease_lost",
        "Run ownership was lost before publishing file changes.",
      );
    await tx`INSERT INTO coding_file_changes(conversation_id,organization_id,user_id,run_id,approval_id,stage,changes)
      VALUES(${s.conversationId},${s.orgId},${s.userId},${s.runId ?? null},${approval},${stage},${tx.json(changes)})`;
    await tx`INSERT INTO coding_run_events(conversation_id,organization_id,user_id,run_id,kind,payload)
      VALUES(${s.conversationId},${s.orgId},${s.userId},${s.runId ?? null},${"diff." + stage},${tx.json({ changes, approval })})`;
  });
}

export function terminal(s: LiveScope, task: string) {
  let left = 64000;
  let queue = Promise.resolve();
  const pending = { stdout: "", stderr: "" };
  function write(kind: string, value: string) {
    if (!value || left <= 0) return;
    const text = sanitizeOutput(redactRunText(value), left).text;
    left -= text.length;
    queue = queue
      .then(() => publish(s, "log." + kind, { task, text }))
      .catch(() => console.warn("Log coding tidak tersimpan"));
  }
  return {
    chunk(kind: "stdout" | "stderr", value: string) {
      if (left <= 0) return;
      const buffer = pending[kind] + value;
      const end = buffer.lastIndexOf("\n") + 1;
      pending[kind] = buffer.slice(end, end + 64000);
      write(kind, buffer.slice(0, end));
    },
    async flush() {
      write("stdout", pending.stdout);
      write("stderr", pending.stderr);
      await queue;
    },
  };
}
