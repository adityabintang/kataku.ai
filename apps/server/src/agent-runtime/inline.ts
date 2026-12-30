import { randomUUID } from "node:crypto";
import { agentRuntimeConfig } from "./config";
import { handleLeasedRun } from "./handler";
import { claimRecoverableInlineRun } from "./queue";
import { PersistentAgentWorker } from "./worker";

// Construction has no timer or model side effect. The application entry point
// starts recovery; explicit resume can submit an already claimed inline lease.
export const inlineAgentWorker = new PersistentAgentWorker(
  handleLeasedRun,
  agentRuntimeConfig,
  `inline-worker-${randomUUID()}`,
  claimRecoverableInlineRun,
);
