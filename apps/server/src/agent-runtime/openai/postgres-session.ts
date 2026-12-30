import type { AgentInputItem } from "@openai/agents";
import { decodeCheckpoint, encodeCheckpoint } from "../checkpoint";
import { sql } from "../../db";
import type { AgentCheckpointState, LeasedRun } from "../types";
import { fromSdkMessages } from "./messages";
import { SessionOwnershipError, type SessionHistoryStore } from "./session";
import { checkpointRuntime, sdkCheckpointMetadata } from "./state";

/** Reuses encrypted checkpoints and the existing lease; no parallel Session history table. */
export function postgresSessionStore(
  run: LeasedRun,
  initialItems: AgentInputItem[],
): SessionHistoryStore {
  const initial = structuredClone(initialItems);
  return {
    async read() {
      const [row] = await sql<any[]>`
        SELECT r.checkpoint_version, c.encrypted_state FROM coding_runs r
        JOIN agent_checkpoints c ON c.run_id=r.id AND c.version=r.checkpoint_version
        WHERE r.id=${run.id} AND r.organization_id=${run.organizationId} AND r.user_id=${run.userId}
          AND r.agent_id=${run.agentId} AND r.conversation_id=${run.conversationId}
          AND r.runtime='openai-agents' AND r.status='running'
          AND r.lease_owner=${run.leaseOwner} AND r.lease_version=${run.leaseVersion}
          AND r.lease_expires_at>clock_timestamp() AND r.stop_requested_at IS NULL`;
      if (!row) throw new SessionOwnershipError();
      const state = decodeCheckpoint(row.encrypted_state, "openai-agents");
      if (checkpointRuntime(state) !== "openai-agents") throw new SessionOwnershipError();
      // In-flight normalized round checkpoints are recovery boundaries. Only SDK-committed
      // session items are append bases; appending to round history would duplicate tool results.
      return {
        version: Number(row.checkpoint_version),
        items: structuredClone(state.sdkSessionItems ?? initial),
      };
    },
    async compareAndSet(version, items) {
      return sql.begin(async (tx) => {
        const [current] = await tx<any[]>`
          SELECT r.id,c.encrypted_state FROM coding_runs r
          JOIN agent_checkpoints c ON c.run_id=r.id AND c.version=r.checkpoint_version
          WHERE r.id=${run.id} AND r.organization_id=${run.organizationId} AND r.user_id=${run.userId}
            AND r.agent_id=${run.agentId} AND r.conversation_id=${run.conversationId}
            AND r.runtime='openai-agents' AND r.status='running' AND r.checkpoint_version=${version}
            AND r.lease_owner=${run.leaseOwner} AND r.lease_version=${run.leaseVersion}
            AND r.lease_expires_at>clock_timestamp() AND r.stop_requested_at IS NULL
          FOR UPDATE OF r`;
        if (!current) return false;
        const previous = decodeCheckpoint(current.encrypted_state, "openai-agents");
        if (checkpointRuntime(previous) !== "openai-agents") return false;
        const state: AgentCheckpointState = {
          ...previous,
          ...sdkCheckpointMetadata(),
          serializedRunState: undefined,
          messages: fromSdkMessages(items),
          sdkSessionItems: structuredClone(items),
        };
        await tx`UPDATE coding_runs SET checkpoint_version=checkpoint_version+1,updated_at=now()
          WHERE id=${run.id} AND organization_id=${run.organizationId} AND user_id=${run.userId}
            AND agent_id=${run.agentId} AND conversation_id=${run.conversationId}
            AND runtime='openai-agents' AND status='running'
            AND checkpoint_version=${version} AND lease_owner=${run.leaseOwner}
            AND lease_version=${run.leaseVersion} AND lease_expires_at>clock_timestamp()
            AND stop_requested_at IS NULL`;
        await tx`INSERT INTO agent_checkpoints(organization_id,user_id,run_id,version,encrypted_state,project_revision)
          VALUES(${run.organizationId},${run.userId},${run.id},${version + 1},${encodeCheckpoint(state)},${state.projectRevision ?? null})`;
        return true;
      });
    },
  };
}
