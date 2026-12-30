/** Isolated approval publication crash fixture; no external workspace or model calls. */
import assert from "node:assert/strict";
import type { ApprovalResultSnapshot } from "../../coding/approval-results";

const fixture = JSON.parse(process.env.AGENT_APPROVAL_CRASH_FIXTURE ?? "null") as {
  approval: any;
  snapshot: ApprovalResultSnapshot;
} | null;
const database = new URL(process.env.DATABASE_URL ?? "");
assert.ok(fixture && ["localhost", "127.0.0.1", "[::1]"].includes(database.hostname));
assert.match(database.pathname, /^\/sdk_recovery_[a-f0-9]+$/);
const { sql, withTenant } = await import("../../db");
const { saveApprovalResult } = await import("../../coding/approval-results");
// Represent an already applied effect. Its separate commit cannot roll back with publication.
await sql`INSERT INTO fixture_side_effects(run_id) VALUES(${fixture.approval.run_id})`;
await withTenant(fixture.approval.organization_id, fixture.approval.user_id, (db) =>
  saveApprovalResult(db, fixture.approval, fixture.snapshot),
);
process.stdout.write("approval_result_committed\n");
setInterval(() => {}, 1000);
await new Promise(() => {});
