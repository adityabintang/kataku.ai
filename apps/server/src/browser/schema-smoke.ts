import postgres from "postgres";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// A disposable schema on a loopback database only. Never migrate the application schema here.
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl || !["localhost", "127.0.0.1", "[::1]"].includes(new URL(databaseUrl).hostname))
  throw new Error("Schema smoke requires a local loopback DATABASE_URL.");
const sql = postgres(databaseUrl, { max: 1, onnotice: () => {} });
const schema = `bb_smoke_${crypto.randomUUID().replaceAll("-", "")}`;
const org = crypto.randomUUID(),
  user = crypto.randomUUID(),
  conversation = crypto.randomUUID(),
  run = crypto.randomUUID(),
  session = crypto.randomUUID(),
  screenshot = crypto.randomUUID();
try {
  await sql.unsafe(`CREATE SCHEMA ${schema}`);
  await sql.unsafe(`SET search_path TO ${schema}, public`);
  await sql.unsafe(`CREATE TABLE organizations(id uuid PRIMARY KEY);
    CREATE TABLE users(id uuid PRIMARY KEY);
    CREATE TABLE conversations(id uuid PRIMARY KEY, organization_id uuid NOT NULL, user_id uuid NOT NULL);
    CREATE TABLE coding_runs(id uuid PRIMARY KEY, organization_id uuid NOT NULL, user_id uuid NOT NULL, conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE);`);
  const migration = await readFile(
    new URL("../../migrations/026_browser_sessions_and_screenshots.sql", import.meta.url),
    "utf8",
  );
  await sql.unsafe(migration);
  await sql.unsafe(migration); // Idempotent rerun.
  await sql`INSERT INTO organizations VALUES (${org})`;
  await sql`INSERT INTO users VALUES (${user})`;
  await sql`INSERT INTO conversations VALUES (${conversation},${org},${user})`;
  await sql`INSERT INTO coding_runs VALUES (${run},${org},${user},${conversation})`;
  await sql`INSERT INTO browser_sessions(id,organization_id,user_id,conversation_id,run_id,sandbox_id,engine,lease_owner,lease_expires_at)
    VALUES (${session},${org},${user},${conversation},${run},'fixture-sandbox','blood','smoke',now()+interval '1 minute')`;
  await assert.rejects(sql`INSERT INTO browser_sessions(organization_id,user_id,conversation_id,run_id,engine,lease_owner,lease_expires_at)
    VALUES (${crypto.randomUUID()},${user},${conversation},${run},'blood','smoke',now())`);
  const key = `browser-screenshots/${org}/${conversation}/${run}/${screenshot}.png`;
  await sql`INSERT INTO browser_screenshots(id,organization_id,user_id,conversation_id,run_id,session_id,tool_call_id,storage_key,page_url,width,height,size_bytes)
    VALUES (${screenshot},${org},${user},${conversation},${run},${session},'call-1',${key},'https://example.com/',1440,900,100)`;
  await sql`DELETE FROM conversations WHERE id=${conversation}`;
  const [retained] =
    await sql`SELECT sandbox_id,status,conversation_id,run_id FROM browser_sessions WHERE id=${session}`;
  assert.equal(retained.sandbox_id, "fixture-sandbox");
  assert.equal(retained.status, "closing");
  assert.equal(retained.conversation_id, null);
  assert.equal(retained.run_id, null);
  const [queued] = await sql`SELECT storage_key FROM browser_screenshot_cleanup`;
  assert.equal(queued.storage_key, key);
  assert.equal((await sql`SELECT id FROM browser_screenshots`).length, 0);
  console.log(
    "Browser schema smoke PASS: real local PostgreSQL, disposable schema, rerun/owner mismatch/cascade/cleanup retention. RLS role matrix deferred.",
  );
} finally {
  // A failed migration can leave its explicit transaction aborted.
  await sql.unsafe("ROLLBACK");
  // Identifier is generated above and cannot contain shell/SQL syntax.
  await sql.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  await sql.end();
}
