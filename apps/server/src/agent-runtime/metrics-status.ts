import { sql } from "../db";
import { readRuntimeMetrics } from "./observability";

try {
  const report = await readRuntimeMetrics(Number(process.argv[2] ?? 24));
  console.log(JSON.stringify({ observedAt: new Date().toISOString(), ...report }, null, 2));
  if (!report.ready) process.exitCode = 2;
} finally {
  await sql.end();
}
