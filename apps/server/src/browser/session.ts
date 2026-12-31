import { sql, withTenant } from "../db";
import { assertRunOwnership } from "../agent-runtime/operation-context";
import type { RunOperationOwner } from "../agent-runtime/decisions";
import { BrowserError, sanitizeBrowserUrl, type RenderingEngine } from "./types";

export interface BrowserSessionRow {
  id: string;
  organization_id: string;
  user_id: string;
  conversation_id: string | null;
  run_id: string | null;
  sandbox_id: string | null;
  engine: RenderingEngine;
  status: "provisioning" | "ready" | "closing" | "closed" | "failed";
  lease_owner: string;
  lease_version: number | string;
  lease_expires_at: Date;
  run_lease_owner: string | null;
  run_lease_version: number | string;
  last_url: string | null;
  cleanup_attempts: number;
  created_at: Date;
}
export class BrowserSessionStore {
  async usedFallback(owner: RunOperationOwner) {
    return withTenant(owner.organizationId, owner.userId, async (db) => {
      await assertRunOwnership(db, owner);
      const [row] = await db`SELECT id FROM browser_sessions
        WHERE organization_id=${owner.organizationId} AND user_id=${owner.userId}
          AND conversation_id=${owner.conversationId} AND run_id=${owner.id}
          AND engine='chromium' LIMIT 1`;
      return Boolean(row);
    });
  }
  async recoveryUrl(owner: RunOperationOwner, allowHttpSnapshot = false) {
    return withTenant(owner.organizationId, owner.userId, async (db) => {
      await assertRunOwnership(db, owner);
      const [row] = await db<
        Pick<BrowserSessionRow, "last_url" | "run_lease_owner" | "run_lease_version">[]
      >`SELECT last_url,run_lease_owner,run_lease_version FROM browser_sessions
        WHERE organization_id=${owner.organizationId} AND user_id=${owner.userId} AND conversation_id=${owner.conversationId} AND run_id=${owner.id}
        ORDER BY created_at DESC LIMIT 1`;
      if (!row) {
        if (!allowHttpSnapshot) return null;
        // A resumed HTTP-only read has no VM row. Only recover a successful
        // source from this fenced run, never a URL supplied in chat text.
        const [prior] = await db`SELECT event->'sources'->0->>'url' AS url
          FROM coding_runs r, jsonb_array_elements(r.events) WITH ORDINALITY AS e(event, pos)
          WHERE r.id=${owner.id} AND r.organization_id=${owner.organizationId}
            AND r.user_id=${owner.userId} AND r.conversation_id=${owner.conversationId}
            AND event->>'toolName'='computer_use' AND event->>'type'='tool_finished'
            AND event->>'status'='done'
          ORDER BY pos DESC LIMIT 1`;
        return prior?.url ? sanitizeBrowserUrl(prior.url) : null;
      }
      return (row.run_lease_owner !== owner.leaseOwner ||
          Number(row.run_lease_version) !== owner.leaseVersion)
        ? row.last_url
        : null;
    });
  }
  async reserve(
    owner: RunOperationOwner,
    controllerOwner: string,
    engine: RenderingEngine = "blood",
  ) {
    return withTenant(owner.organizationId, owner.userId, async (tx) => {
      await assertRunOwnership(tx, owner);
      const [row] = await tx<
        BrowserSessionRow[]
      >`INSERT INTO browser_sessions(organization_id,user_id,conversation_id,run_id,
        engine,lease_owner,lease_version,lease_expires_at,run_lease_owner,run_lease_version)
        VALUES(${owner.organizationId},${owner.userId},${owner.conversationId},${owner.id},${engine},${controllerOwner},1,
          clock_timestamp()+interval '60 seconds',${owner.leaseOwner},${owner.leaseVersion})
        ON CONFLICT(organization_id,user_id,conversation_id,run_id) WHERE status IN ('provisioning','ready','closing') DO NOTHING RETURNING *`;
      if (!row)
        throw new BrowserError(
          "session_expired",
          "A previous browser session must finish cleanup before provisioning.",
        );
      return row;
    });
  }
  async assertOwned(
    owner: RunOperationOwner,
    session: BrowserSessionRow,
    touch = false,
  ): Promise<BrowserSessionRow> {
    return withTenant(owner.organizationId, owner.userId, async (tx) => {
      await assertRunOwnership(tx, owner);
      const [row] = await tx<BrowserSessionRow[]>`UPDATE browser_sessions SET
        last_activity_at=CASE WHEN ${touch} THEN clock_timestamp() ELSE last_activity_at END,
        lease_expires_at=clock_timestamp()+interval '60 seconds'
        WHERE id=${session.id} AND organization_id=${owner.organizationId} AND user_id=${owner.userId}
          AND conversation_id=${owner.conversationId} AND run_id=${owner.id}
          AND lease_owner=${session.lease_owner} AND lease_version=${Number(session.lease_version)}
          AND run_lease_owner IS NOT DISTINCT FROM ${owner.leaseOwner} AND run_lease_version=${owner.leaseVersion}
          AND status IN ('provisioning','ready') AND lease_expires_at>clock_timestamp() RETURNING *`;
      if (!row) throw new BrowserError("lease_lost", "Browser session ownership was lost.");
      return row;
    });
  }
  async attach(owner: RunOperationOwner, session: BrowserSessionRow, sandboxId: string) {
    return withTenant(owner.organizationId, owner.userId, async (tx) => {
      await assertRunOwnership(tx, owner);
      const [row] = await tx<
        BrowserSessionRow[]
      >`UPDATE browser_sessions SET sandbox_id=${sandboxId},status='ready',
        lease_expires_at=clock_timestamp()+interval '60 seconds',last_activity_at=clock_timestamp()
        WHERE id=${session.id} AND organization_id=${owner.organizationId} AND user_id=${owner.userId}
          AND lease_owner=${session.lease_owner} AND lease_version=${Number(session.lease_version)}
          AND run_lease_owner IS NOT DISTINCT FROM ${owner.leaseOwner} AND run_lease_version=${owner.leaseVersion}
          AND status='provisioning' AND lease_expires_at>clock_timestamp() RETURNING *`;
      if (!row) throw new BrowserError("lease_lost", "Browser lease was lost while provisioning.");
      return row;
    });
  }
  async saveUrl(owner: RunOperationOwner, session: BrowserSessionRow, url: string) {
    const safe = sanitizeBrowserUrl(url);
    await withTenant(owner.organizationId, owner.userId, async (tx) => {
      await assertRunOwnership(tx, owner);
      const rows =
        await tx`UPDATE browser_sessions SET last_url=${safe},last_activity_at=clock_timestamp()
        WHERE id=${session.id} AND organization_id=${owner.organizationId} AND user_id=${owner.userId}
          AND lease_owner=${session.lease_owner} AND lease_version=${Number(session.lease_version)} AND status='ready'
          AND lease_expires_at>clock_timestamp() RETURNING id`;
      if (!rows.length)
        throw new BrowserError(
          "lease_lost",
          "Browser lease was lost before persisting its public URL.",
        );
    });
  }
  async retirePrevious(owner: RunOperationOwner) {
    return withTenant(owner.organizationId, owner.userId, async (tx) => {
      await assertRunOwnership(tx, owner);
      return tx<
        BrowserSessionRow[]
      >`UPDATE browser_sessions SET status='closing',lease_expires_at=clock_timestamp(),cleanup_retry_at=clock_timestamp()
        WHERE organization_id=${owner.organizationId} AND user_id=${owner.userId} AND conversation_id=${owner.conversationId}
          AND run_id=${owner.id} AND status IN ('provisioning','ready','failed') RETURNING *`;
    });
  }
  async closeOwned(owner: RunOperationOwner, session: BrowserSessionRow) {
    // Completion/stop can make the run non-running before finally executes. The
    // original run fence must still match; a replaced worker cannot close its
    // successor's session.
    await withTenant(owner.organizationId, owner.userId, async (tx) => {
      const [run] =
        await tx`SELECT id FROM coding_runs WHERE id=${owner.id} AND organization_id=${owner.organizationId}
        AND user_id=${owner.userId} AND conversation_id=${owner.conversationId} AND runtime=${owner.runtime}
        AND lease_version=${owner.leaseVersion} AND lease_owner IS NOT DISTINCT FROM ${owner.leaseOwner} FOR SHARE`;
      if (!run) return;
      await tx`UPDATE browser_sessions SET status='closing',lease_expires_at=clock_timestamp(),cleanup_retry_at=clock_timestamp()
        WHERE id=${session.id} AND organization_id=${owner.organizationId} AND user_id=${owner.userId}
          AND lease_owner=${session.lease_owner} AND lease_version=${Number(session.lease_version)}
          AND run_lease_owner IS NOT DISTINCT FROM ${owner.leaseOwner} AND run_lease_version=${owner.leaseVersion}
          AND status IN ('provisioning','ready','failed')`;
    });
  }
  async recordLateResource(session: BrowserSessionRow, sandboxId: string) {
    // Durable cleanup metadata only: this never transfers live browser control.
    // It also covers a create that finishes after run cancellation/lease loss.
    await sql`UPDATE browser_sessions SET sandbox_id=${sandboxId},status='closing',
      lease_expires_at=CASE WHEN status='closing' THEN lease_expires_at ELSE clock_timestamp() END,
      cleanup_retry_at=clock_timestamp()
      WHERE id=${session.id} AND organization_id=${session.organization_id} AND user_id=${session.user_id}
        AND run_lease_version=${Number(session.run_lease_version)}
        AND (sandbox_id IS NULL OR sandbox_id=${sandboxId})`;
  }
  async scheduleStale() {
    await sql`UPDATE browser_sessions b SET status='closing',lease_expires_at=clock_timestamp(),cleanup_retry_at=clock_timestamp()
      WHERE b.status IN ('provisioning','ready','failed') AND (b.lease_expires_at<=clock_timestamp()
        OR b.last_activity_at<clock_timestamp()-interval '5 minutes'
        OR NOT EXISTS(SELECT 1 FROM coding_runs r WHERE r.id=b.run_id AND r.organization_id=b.organization_id AND r.user_id=b.user_id
          AND r.conversation_id=b.conversation_id AND r.status='running' AND r.stop_requested_at IS NULL
          AND r.lease_version=b.run_lease_version AND r.lease_owner IS NOT DISTINCT FROM b.run_lease_owner
          AND ((r.persistent=false AND r.lease_owner IS NULL) OR r.lease_expires_at>clock_timestamp())))`;
  }
  async pendingCleanup() {
    return sql<BrowserSessionRow[]>`SELECT * FROM browser_sessions WHERE status='closing'
      AND lease_expires_at<=clock_timestamp() AND cleanup_retry_at<=clock_timestamp() ORDER BY cleanup_retry_at LIMIT 25`;
  }
  async claimCleanup(id: string, worker: string) {
    const [row] = await sql<
      BrowserSessionRow[]
    >`UPDATE browser_sessions SET lease_owner=${worker},lease_version=lease_version+1,
      lease_expires_at=clock_timestamp()+interval '60 seconds' WHERE id=${id} AND status='closing'
      AND lease_expires_at<=clock_timestamp() AND cleanup_retry_at<=clock_timestamp() RETURNING *`;
    return row;
  }
  async assertCleanup(session: BrowserSessionRow) {
    const rows =
      await sql`SELECT id FROM browser_sessions WHERE id=${session.id} AND organization_id=${session.organization_id}
      AND user_id=${session.user_id} AND status='closing' AND lease_owner=${session.lease_owner}
      AND lease_version=${Number(session.lease_version)} AND lease_expires_at>clock_timestamp()`;
    if (!rows.length) throw new BrowserError("lease_lost", "Browser cleanup ownership was lost.");
  }
  async completeCleanup(session: BrowserSessionRow) {
    const rows =
      await sql`UPDATE browser_sessions SET status='closed',closed_at=clock_timestamp(),lease_expires_at=clock_timestamp()
      WHERE id=${session.id} AND status='closing' AND lease_owner=${session.lease_owner}
      AND lease_version=${Number(session.lease_version)} AND lease_expires_at>clock_timestamp() RETURNING id`;
    if (!rows.length) throw new BrowserError("lease_lost", "Browser cleanup lease expired.");
  }
  async failCleanup(session: BrowserSessionRow) {
    const delay = Math.min(1800, 2 ** Math.min(session.cleanup_attempts + 1, 11));
    await sql`UPDATE browser_sessions SET cleanup_attempts=cleanup_attempts+1,cleanup_retry_at=clock_timestamp()+${delay}*interval '1 second',
      lease_expires_at=clock_timestamp() WHERE id=${session.id} AND status='closing' AND lease_owner=${session.lease_owner}
      AND lease_version=${Number(session.lease_version)} AND lease_expires_at>clock_timestamp()`;
  }
}
