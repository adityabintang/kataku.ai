import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "./db";

const dir = join(import.meta.dir, "../migrations");
const files = (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort();
try {
  // Some migrations own BEGIN/COMMIT. Keep their statements on one reserved
  // connection instead of dispatching an explicit transaction through the pool.
  const connection = await sql.reserve();
  try {
    for (const f of files) {
      console.log(`Applying ${f}`);
      await connection.unsafe(await readFile(join(dir, f), "utf8"));
    }
    console.log("Migrations complete");
  } catch (error) {
    await connection.unsafe("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    connection.release();
  }
} finally {
  await sql.end();
}
