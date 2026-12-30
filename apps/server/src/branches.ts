/**
 * Message versions. A conversation is a tree; the thread the user sees (and the only thread
 * sent to a model) is the path from the root to `conversations.active_leaf_id`.
 */
import { sql } from "./db";

type Db = typeof sql;

export type TreeNode = { id: string; parentId: string | null; role: string; createdAt: number };

/** Newest descendant of `fromId`, following the most recent child at every step. */
export function latestLeaf(nodes: TreeNode[], fromId: string): string {
  const newestChild = new Map<string, TreeNode>();
  for (const node of nodes) {
    if (!node.parentId) continue;
    const current = newestChild.get(node.parentId);
    if (!current || node.createdAt >= current.createdAt) newestChild.set(node.parentId, node);
  }
  let id = fromId;
  const seen = new Set<string>();
  while (!seen.has(id)) {
    seen.add(id);
    const child = newestChild.get(id);
    if (!child) break;
    id = child.id;
  }
  return id;
}

/** Sibling ids (same parent and role) for every node that has more than one version. */
export function versionsFor(nodes: TreeNode[], path: string[]) {
  const groups = new Map<string, TreeNode[]>();
  const key = (node: TreeNode) => `${node.parentId ?? "root"}:${node.role}`;
  for (const node of nodes) {
    const group = groups.get(key(node));
    if (group) group.push(node);
    else groups.set(key(node), [node]);
  }
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const result = new Map<string, { ids: string[]; index: number }>();
  for (const id of path) {
    const node = byId.get(id);
    if (!node) continue;
    const ids = (groups.get(key(node)) ?? [])
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((item) => item.id);
    if (ids.length > 1) result.set(id, { ids, index: ids.indexOf(id) });
  }
  return result;
}

export async function treeNodes(conversationId: string, db: Db = sql): Promise<TreeNode[]> {
  const rows = await db<any[]>`
    SELECT id, parent_id, role, created_at FROM messages
    WHERE conversation_id=${conversationId} ORDER BY created_at, id`;
  return rows.map((row) => ({
    id: row.id,
    parentId: row.parent_id,
    role: row.role,
    createdAt: new Date(row.created_at).getTime(),
  }));
}

export async function activeLeaf(conversationId: string, db: Db = sql): Promise<string | null> {
  const [row] = await db<any[]>`SELECT active_leaf_id FROM conversations WHERE id=${conversationId}`;
  return row?.active_leaf_id ?? null;
}

export async function setActiveLeaf(conversationId: string, messageId: string | null, db: Db = sql) {
  await db`UPDATE conversations SET active_leaf_id=${messageId}, updated_at=now() WHERE id=${conversationId}`;
}

/** Full message rows on the active path, oldest first. */
export async function activePath(conversationId: string, db: Db = sql): Promise<any[]> {
  return db<any[]>`
    WITH RECURSIVE path AS (
      SELECT m.*, 0 AS depth FROM messages m
      JOIN conversations c ON c.active_leaf_id=m.id AND c.id=m.conversation_id
      WHERE c.id=${conversationId}
      UNION ALL
      SELECT parent.*, path.depth + 1 FROM messages parent
      JOIN path ON parent.id=path.parent_id AND parent.conversation_id=path.conversation_id
    )
    SELECT * FROM path ORDER BY depth DESC`;
}

export const busyMessage =
  "Agent masih bekerja atau menunggu persetujuan di percakapan ini. Selesaikan atau hentikan dulu.";

/**
 * Compatibility for older processes that persisted Stop without cancelling the
 * run immediately. New Stop requests cancel and fence the owner atomically.
 */
export async function waitForStoppingRun(conversationId: string, timeoutMs: number, db: Db = sql) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const [row] = await db<any[]>`
      SELECT 1 FROM coding_runs WHERE conversation_id=${conversationId} AND persistent
        AND status='running' AND stop_requested_at IS NOT NULL LIMIT 1`;
    if (!row) return;
    await Bun.sleep(250);
  }
}

/**
 * Whether switching versions now would let in-flight work attach to the wrong branch.
 * `running` reports whether this process is executing a turn for the conversation's agent.
 */
export async function conversationBusy(conversationId: string, running: boolean, db: Db = sql) {
  const [row] = await db<any[]>`
    SELECT (
      EXISTS(SELECT 1 FROM coding_runs WHERE conversation_id=${conversationId}
        AND (persistent OR runtime='openai-agents' OR lease_owner IS NOT NULL)
        AND status IN ('queued','running','retrying','waiting','waiting_input'))
      OR (${running} AND EXISTS(SELECT 1 FROM coding_runs
        WHERE conversation_id=${conversationId} AND status='running'))
      OR EXISTS(SELECT 1 FROM shell_approvals WHERE conversation_id=${conversationId}
        AND status IN ('pending','approved') AND expires_at > now())
    ) AS busy`;
  return Boolean(row?.busy);
}

/**
 * Runs that belong to the visible thread. A run that produced an answer follows its answer;
 * one that never did (still working, failed or cancelled) follows the prompt, newest only.
 */
export function visibleRuns<
  T extends { id: string; assistantMessageId: string | null; promptMessageId: string | null },
>(runs: T[], path: Set<string>): T[] {
  const newestUnanswered = new Map<string, string>();
  for (const run of runs) {
    if (!run.assistantMessageId && run.promptMessageId) {
      newestUnanswered.set(run.promptMessageId, run.id);
    }
  }
  return runs.filter((run) => {
    if (run.assistantMessageId) return path.has(run.assistantMessageId);
    if (!run.promptMessageId) return true;
    return path.has(run.promptMessageId) && newestUnanswered.get(run.promptMessageId) === run.id;
  });
}
