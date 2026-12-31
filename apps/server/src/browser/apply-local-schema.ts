import postgres from "postgres";
import { readFile } from "node:fs/promises";
const raw = process.env.DATABASE_URL;
if (!raw || !["localhost", "127.0.0.1", "[::1]"].includes(new URL(raw).hostname))
  throw new Error("Browser development migration requires a local loopback DATABASE_URL.");
const sql = postgres(raw, { max: 1, onnotice: () => {} });
try {
  const [schema] =
    await sql`SELECT EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid=to_regclass('coding_runs') AND attname='lease_version') AS ready`;
  if (!schema.ready) throw new Error("Existing Kataku run schema is not ready.");
  await sql.unsafe(
    await readFile(
      new URL("../../migrations/026_browser_sessions_and_screenshots.sql", import.meta.url),
      "utf8",
    ),
  );
  console.log("Browser migration 026 applied to the existing local database only.");
} finally {
  await sql.end();
}
