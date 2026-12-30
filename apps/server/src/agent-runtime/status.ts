import { sql } from "../db";

try {
  const runs = await sql`
    SELECT id AS run_id, status, persistent AS via_worker, rounds,
           lease_owner AS worker, lease_expires_at, updated_at
    FROM coding_runs
    WHERE status IN ('queued', 'retrying', 'running', 'waiting', 'waiting_input', 'paused')
    ORDER BY updated_at DESC`;
  if (runs.length) console.table(runs);
  else console.log("Tidak ada run yang aktif atau menunggu.");
} finally {
  await sql.end();
}
