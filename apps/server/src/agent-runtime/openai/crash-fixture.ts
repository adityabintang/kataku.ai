/** Private subprocess for smoke-recovery.ts. Never targets an application database. */
import assert from "node:assert/strict";
import type { RunDecision, RunOperationOwner } from "../decisions";
import type { ToolCall } from "../../llm";

const fixture = JSON.parse(process.env.AGENT_CRASH_FIXTURE ?? "null") as {
  owner: RunOperationOwner;
  decision: RunDecision;
  call: ToolCall;
} | null;
const database = new URL(process.env.DATABASE_URL ?? "");
assert.ok(fixture && ["localhost", "127.0.0.1", "[::1]"].includes(database.hostname));
assert.match(database.pathname, /^\/sdk_recovery_[a-f0-9]+$/);
const { saveArtifact } = await import("../../artifacts");
const { PostgresRunDecisionStore } = await import("../postgres-decisions");
const { owner, decision, call } = fixture;
await new PostgresRunDecisionStore(owner).execute(decision, 0, call, async () => {
  await saveArtifact(
    { orgId: owner.organizationId, userId: owner.userId },
    {
      name: "killed-process-fixture.txt",
      content: "Committed before forced process termination.",
      kind: "document",
      sourceKey: "killed-process-fixture",
    },
  );
  process.stdout.write("effect_committed\n");
  // Keep this process alive until the parent kills it. No ledger completion/finally is possible.
  setInterval(() => {}, 1000);
  return await new Promise<string>(() => {});
});
