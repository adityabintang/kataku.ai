import { handleLeasedRun } from "./handler";
import { sql } from "../db";
import { agentRuntimeConfig } from "./config";
import { PersistentAgentWorker } from "./worker";
import { stopQuality } from "./quality/control";
import { startLiveEvaluation } from "./quality/live-eval";

if (!agentRuntimeConfig.enabled) {
  console.error("Persistent agent worker is disabled. Set AGENT_PERSISTENT_ENABLED=true.");
  process.exit(1);
}

export const worker = new PersistentAgentWorker(handleLeasedRun);

worker.start();
startLiveEvaluation();
console.log(`Persistent agent worker started: ${worker.id}`);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, async () => {
    stopQuality();
    await worker.stop();
    await sql.end();
    process.exit(0);
  });
}
