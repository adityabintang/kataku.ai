import { sql } from "./db";

export type MemoryScope = { organizationId: string; agentId: string; userId: string };
export type MemoryEntryRow = {
  id: string;
  organization_id: string;
  agent_id: string;
  user_id: string;
  content: string;
  pinned: boolean;
  created_at: string | Date;
};

export const MAX_MEMORY_CONTENT_LENGTH = 10000;
export const MAX_MEMORY_LIMIT = 100;

export const mapMemoryEntry = (r: MemoryEntryRow) => ({
  id: r.id,
  organizationId: r.organization_id,
  agentId: r.agent_id,
  userId: r.user_id,
  content: r.content,
  pinned: r.pinned ?? false,
  createdAt: r.created_at,
});

export function toISOLike(value: string | Date): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

export const mapMemoryEntryExternal = (r: MemoryEntryRow) => ({
  id: r.id,
  content: r.content,
  createdAt: toISOLike(r.created_at),
});

export function clampLimit(limit: number | undefined, fallback = 50): number {
  if (limit === undefined || Number.isNaN(limit)) return fallback;
  return Math.min(Math.max(Math.trunc(limit), 1), MAX_MEMORY_LIMIT);
}

export function validateMemoryContent(content: unknown): string | null {
  if (typeof content !== "string") return null;
  const trimmed = content.trim();
  if (trimmed.length < 1 || trimmed.length > MAX_MEMORY_CONTENT_LENGTH) return null;
  return trimmed;
}

export async function listMemory(scope: MemoryScope, limit?: number) {
  const rows = await sql<MemoryEntryRow[]>`
    SELECT * FROM memory_entries
    WHERE agent_id=${scope.agentId} AND user_id=${scope.userId}
    ORDER BY pinned DESC, created_at DESC, id DESC
    LIMIT ${clampLimit(limit)}`;
  return rows;
}

export async function searchMemory(scope: MemoryScope, query: string, limit?: number) {
  const q = query.trim();
  if (!q) return listMemory(scope, limit);
  const pattern = `%${q.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
  const rows = await sql<MemoryEntryRow[]>`
    SELECT * FROM memory_entries
    WHERE agent_id=${scope.agentId} AND user_id=${scope.userId} AND content ILIKE ${pattern} ESCAPE '\'
    ORDER BY created_at DESC, id DESC
    LIMIT ${clampLimit(limit)}`;
  return rows;
}

export async function getMemory(scope: MemoryScope, id: string) {
  const rows = await sql<MemoryEntryRow[]>`
    SELECT * FROM memory_entries
    WHERE agent_id=${scope.agentId} AND user_id=${scope.userId} AND id=${id}
    LIMIT 1`;
  return rows[0] ?? null;
}

export async function setMemoryPinned(
  scope: MemoryScope,
  id: string,
  pinned: boolean,
): Promise<boolean> {
  const rows = await sql<{ id: string }[]>`
    UPDATE memory_entries SET pinned=${pinned}
    WHERE agent_id=${scope.agentId} AND user_id=${scope.userId} AND id=${id}
    RETURNING id`;
  return rows.length > 0;
}

export async function addMemory(scope: MemoryScope, content: string) {
  const rows = await sql<MemoryEntryRow[]>`
    INSERT INTO memory_entries (organization_id, agent_id, user_id, content)
    VALUES (${scope.organizationId}, ${scope.agentId}, ${scope.userId}, ${content})
    RETURNING *`;
  return rows[0];
}

export async function deleteMemory(scope: MemoryScope, id: string): Promise<boolean> {
  const rows = await sql<{ id: string }[]>`
    DELETE FROM memory_entries
    WHERE agent_id=${scope.agentId} AND user_id=${scope.userId} AND id=${id}
    RETURNING id`;
  return rows.length > 0;
}

export async function listMemoryForPrompt(
  scope: Pick<MemoryScope, "agentId" | "userId">,
  limit = 20,
) {
  const rows = await sql<{ content: string }[]>`
    SELECT content FROM memory_entries
    WHERE agent_id=${scope.agentId} AND user_id=${scope.userId}
    ORDER BY pinned DESC, created_at DESC, id DESC
    LIMIT ${clampLimit(limit, 20)}`;
  return rows;
}

export const MEMORY_SUMMARY_BYTE_CAP = 2048;

export async function composeMemorySummary(
  scope: Pick<MemoryScope, "agentId" | "userId">,
  options: { limit?: number; byteCap?: number } = {},
): Promise<string> {
  const rows = await listMemoryForPrompt(scope, options.limit ?? 20);
  if (rows.length === 0) return "";
  const byteCap = options.byteCap ?? MEMORY_SUMMARY_BYTE_CAP;
  const lines: string[] = [];
  let total = 0;
  let truncated = false;
  for (const row of rows) {
    const line = `- ${row.content}`;
    const size = Buffer.byteLength(line, "utf8");
    if (total + size > byteCap) {
      truncated = true;
      break;
    }
    lines.push(line);
    total += size;
  }
  if (lines.length === 0) return "";
  const parts = ["# Memory", ...lines];
  if (truncated) {
    parts.push(
      `Memory dipangkas agar ringkas. Untuk menelusuri catatan lama, gunakan tool search_memory.`,
    );
  }
  return parts.join("\n");
}
