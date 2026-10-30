import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "./db";

const dir = join(import.meta.dir, "../migrations");
const files = (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort();
for (const f of files) {
  console.log(`Applying ${f}`);
  await sql.unsafe(await readFile(join(dir, f), "utf8"));
}
console.log("Migrations complete");
await sql.end();
