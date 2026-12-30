import { sql } from "../db";
import { readLegacyCleanupGate } from "./stabilization";

try {
  const gate = await readLegacyCleanupGate();
  console.log(JSON.stringify({ observedAt: new Date().toISOString(), ...gate }, null, 2));
  // Exit 2 distinguishes an observed closed gate from an execution error (1).
  if (!gate.canRemoveLegacyRuntime) process.exitCode = 2;
} finally {
  await sql.end();
}
