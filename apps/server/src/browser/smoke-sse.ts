import assert from "node:assert/strict";
import { sql } from "../db";
import { sha256 } from "../crypto";
if (
  !process.env.DATABASE_URL ||
  !["localhost", "127.0.0.1", "[::1]"].includes(new URL(process.env.DATABASE_URL).hostname)
)
  throw new Error("Local database required.");
const runId = process.argv[2];
assert.match(runId ?? "", /^[a-f0-9-]{36}$/i);
const [run] =
  await sql`SELECT r.* FROM coding_runs r JOIN organizations o ON o.id=r.organization_id WHERE r.id=${runId!} AND o.name='SDK Pilot' AND r.status='completed'`;
assert.ok(run);
const token = crypto.randomUUID(),
  timers: ReturnType<typeof setInterval>[] = [],
  original = globalThis.setInterval;
// Import the real API handler without starting scheduler/telemetry intervals:
// this read-only smoke must never deliver unrelated scheduled messages.
globalThis.setInterval = ((..._args: unknown[]) => {
  const timer = original(() => {}, 2 ** 30);
  timers.push(timer);
  return timer;
}) as typeof setInterval;
try {
  const { default: server } = await import("../index");
  globalThis.setInterval = original;
  for (const timer of timers) clearInterval(timer);
  await sql`INSERT INTO sessions(user_id,token_hash,expires_at) VALUES(${run.user_id},${sha256(token)},clock_timestamp()+interval '10 minutes')`;
  const response = await server.fetch(
    new Request(`http://localhost/api/coding-runs/${run.id}/events`, {
      headers: {
        Authorization: `Bearer ${token}`,
        "X-Organization-Id": run.organization_id,
        Accept: "text/event-stream",
      },
      signal: AbortSignal.timeout(15000),
    }),
  );
  assert.equal(response.status, 200);
  assert.match(response.headers.get("Content-Type") ?? "", /text\/event-stream/);
  const text = await response.text();
  const activities = text
    .split(/\r?\n\r?\n/)
    .filter((frame) => /^event:\s*activity\s*$/m.test(frame))
    .map((frame) => JSON.parse(frame.match(/^data:\s*(.+)$/m)![1]!))
    .filter((event) => event.type === "browser_activity");
  assert.equal(activities.length, 2);
  assert.ok(activities.every((e) => e.toolCallId && e.browserActivity.engine === "blood"));
  assert.ok(
    activities.some((e) => e.browserActivity.screenshotId && e.browserActivity.width === 1440),
  );
  assert.ok(!/bodyBase64|storage_key|wss?:\/\/|Bearer\s/i.test(JSON.stringify(activities)));
  console.log(
    JSON.stringify({
      sse: "PASS",
      realApiHandler: true,
      realPg: true,
      actualPersistedActivities: activities.length,
      screenshotMetadata: true,
      rawBinaryOrCdp: false,
      backgroundIntervalsDisabledForHarness: true,
    }),
  );
} finally {
  globalThis.setInterval = original;
  for (const timer of timers) clearInterval(timer);
  await sql`DELETE FROM sessions WHERE token_hash=${sha256(token)}`;
  await sql.end();
}
