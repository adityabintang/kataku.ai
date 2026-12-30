/** Restore an existing Kataku archive only into a freshly created disposable DB. */
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { readFile, realpath } from "node:fs/promises";
import { resolve, dirname, basename, join } from "node:path";
import postgres from "postgres";
import { config } from "../config";

const serverDirectory = await realpath(resolve(import.meta.dir, "../.."));
const archive = await realpath(resolve(process.argv[2] ?? ""));
assert.equal(dirname(archive).toLowerCase(), serverDirectory.toLowerCase());
assert.match(basename(archive), /^kataku-backup-[0-9TZ.-]+\.dump$/);
const hash = createHash("sha256").update(await readFile(archive)).digest("hex");
const url = new URL(config.databaseUrl);
assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(url.hostname));
const database = `sdk_restore_${randomUUID().replaceAll("-", "")}`;
assert.match(database, /^sdk_restore_[a-f0-9]{32}$/);
const root = postgres(url.href, { max: 1, onnotice: () => {} });
let created = false;
let restored: ReturnType<typeof postgres> | undefined;
try {
  await root`CREATE DATABASE ${root(database)}`;
  created = true;
  await new Promise<void>((accept, reject) => {
    const child = spawn(join(process.env.PG_BIN ?? "E:/PostgreSQL/bin", "pg_restore.exe"), [
      "--host", url.hostname, "--port", url.port || "5432", "--username", decodeURIComponent(url.username),
      "--dbname", database, "--exit-on-error", "--no-password", archive,
    ], { windowsHide: true, env: { ...process.env, PGPASSWORD: decodeURIComponent(url.password) },
      stdio: ["ignore", "ignore", "pipe"] });
    child.stderr.resume();
    child.once("error", () => reject(new Error("pg_restore could not start")));
    child.once("exit", (code) => code === 0 ? accept() : reject(new Error(`pg_restore failed: ${code}`)));
  });
  url.pathname = `/${database}`;
  restored = postgres(url.href, { max: 1, onnotice: () => {} });
  const [counts] = await restored`
    SELECT (SELECT count(*)::int FROM users) AS users,
      (SELECT count(*)::int FROM conversations) AS conversations,
      (SELECT count(*)::int FROM coding_runs) AS runs,
      (SELECT count(*)::int FROM messages) AS messages`;
  const [schema] = await restored`
    SELECT EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid=to_regclass('coding_runs')
      AND attname='runtime' AND NOT attisdropped) AS runtime_column`;
  console.log(JSON.stringify({ stage: "restore_verified", archive: basename(archive), sha256: hash,
    counts, runtimeColumnInBackup: schema?.runtime_column, applicationDatabaseModified: false }));
} finally {
  await restored?.end();
  try {
    if (created) {
      await root`DROP DATABASE ${root(database)} WITH (FORCE)`;
      console.log(JSON.stringify({ stage: "disposable_restore_database_removed" }));
    }
  } finally {
    await root.end();
  }
}
