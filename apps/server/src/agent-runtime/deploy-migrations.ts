/** Explicit operator command: verified backup, then atomic migrations 018–025. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { sql } from "../db";
import { config } from "../config";

assert.ok(process.argv.includes("--apply"), "Explicit --apply is required");
const database = new URL(config.databaseUrl);
assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(database.hostname), "Local database only");
const bin = process.env.PG_BIN ?? "E:/PostgreSQL/bin";
const backup = join(import.meta.dir, "../../", `kataku-backup-${new Date().toISOString().replaceAll(":", "-").replaceAll(".", "-")}.dump`);
const environment = { ...process.env, PGPASSWORD: decodeURIComponent(database.password) };
const connection = ["--host", database.hostname, "--port", database.port || "5432", "--username", decodeURIComponent(database.username)];
async function command(name: string, args: string[]) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(join(bin, `${name}.exe`), args, { env: environment, windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
    // Do not print database diagnostics that may contain sensitive identifiers.
    child.stderr.resume();
    child.once("error", () => reject(new Error(`${name} could not start`)));
    child.once("exit", (code) => code === 0 ? resolve() : reject(new Error(`${name} failed with exit ${code}`)));
  });
}
try {
  await command("pg_dump", [...connection, "--dbname", decodeURIComponent(database.pathname.slice(1)), "--format=custom", "--file", backup, "--no-password"]);
  assert.ok((await stat(backup)).size > 0);
  await command("pg_restore", ["--list", backup]);
  await command("pg_restore", ["--file", "NUL", backup]);
  const backupHash = createHash("sha256").update(await readFile(backup)).digest("hex");
  console.log(JSON.stringify({ stage: "backup_verified", backup, bytes: (await stat(backup)).size, sha256: backupHash,
    verification: "archive listing and complete SQL extraction; not a restore drill" }));
  const files = ["018_agent_runtime.sql", "019_agent_decisions.sql", "020_agent_operation_receipts.sql",
    "021_coding_approval_results.sql", "022_agent_project_migrations.sql", "023_coding_approval_execution_leases.sql",
    "024_agent_provider_retry_budget.sql", "025_telegram_run_replies.sql"];
  const migrations = await Promise.all(files.map(async (name) => ({ name,
    source: await readFile(join(import.meta.dir, "../../migrations", name), "utf8") })));
  await sql.begin(async (tx) => {
    await tx`SET LOCAL lock_timeout='5s'`;
    await tx`SET LOCAL statement_timeout='60s'`;
    await tx`SELECT pg_advisory_xact_lock(hashtextextended('kataku-sdk-migration-018-025',0))`;
    await tx`LOCK TABLE coding_runs,shell_approvals IN ACCESS EXCLUSIVE MODE`;
    for (const migration of migrations) await tx.unsafe(migration.source);
  });
  console.log(JSON.stringify({ stage: "migrations_committed", files, backup,
    migrationHashes: migrations.map(({ name, source }) => ({ name, sha256: createHash("sha256").update(source).digest("hex") })) }));
} finally {
  await sql.end();
}
