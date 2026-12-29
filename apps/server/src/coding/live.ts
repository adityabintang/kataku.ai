import { redactRunText } from "./agent-run";
import { sql } from "../db";
import type { ProjectScope } from "./projects";
import { sanitizeOutput } from "./workspace";
import type { Change } from "./changes";

export type LiveScope = ProjectScope & { runId?: string | null };
export async function publish(s: LiveScope, kind: string, payload: object = {}) {
  await sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${s.conversationId},0))`;
    await tx`INSERT INTO coding_run_events(conversation_id,organization_id,user_id,run_id,kind,payload)
      VALUES(${s.conversationId},${s.orgId},${s.userId},${s.runId ?? null},${kind},${sql.json(JSON.parse(JSON.stringify(payload)))})`;
  });
}

export async function saveChanges(
  s: LiveScope,
  changes: Change[],
  approval: string | null,
  stage: "proposed" | "applied",
) {
  if (!changes.length) return;
  await sql`INSERT INTO coding_file_changes(conversation_id,organization_id,user_id,run_id,approval_id,stage,changes)
    VALUES(${s.conversationId},${s.orgId},${s.userId},${s.runId ?? null},${approval},${stage},${sql.json(changes)})`;
  await publish(s, "diff." + stage, { changes, approval });
}

export function terminal(s: LiveScope, task: string) {
  let left = 64000;
  let queue = Promise.resolve();
  const pending = { stdout: "", stderr: "" };
  function write(kind: string, value: string) {
    if (!value || left <= 0) return;
    const text = sanitizeOutput(redactRunText(value), left).text;
    left -= text.length;
    queue = queue
      .then(() => publish(s, "log." + kind, { task, text }))
      .catch(() => console.warn("Log coding tidak tersimpan"));
  }
  return {
    chunk(kind: "stdout" | "stderr", value: string) {
      if (left <= 0) return;
      const buffer = pending[kind] + value;
      const end = buffer.lastIndexOf("\n") + 1;
      pending[kind] = buffer.slice(end, end + 64000);
      write(kind, buffer.slice(0, end));
    },
    async flush() {
      write("stdout", pending.stdout);
      write("stderr", pending.stderr);
      await queue;
    },
  };
}
