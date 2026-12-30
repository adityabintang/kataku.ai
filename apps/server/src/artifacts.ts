import { Buffer } from "node:buffer";
import { sql, withTenant } from "./db";
import { assertOperationOwnership, recordOperationReceipt } from "./agent-runtime/operation-context";

export const artifactFileLimit = 200 * 1024;
export const artifactContextLimit = 400 * 1024;
export const artifactReferenceLimit = 64;
export const sourceArtifactLimit = 5_000_000;
export const uploadExtensions = ["txt", "md", "csv", "tsv", "json", "log", "yaml", "yml", "xml"];

export type ArtifactKind = "document" | "code";
export type ChatMode = "plan" | "agent";
export type ArtifactScope = { orgId: string; userId: string };

type RevisionRow = {
  id: string;
  artifact_id: string;
  name: string;
  kind: ArtifactKind;
  version: number;
  bytes: number;
  created_at: Date;
};

function revisionSummary(row: RevisionRow) {
  return {
    revisionId: row.id,
    artifactId: row.artifact_id,
    name: row.name,
    kind: row.kind,
    version: row.version,
    bytes: row.bytes,
    createdAt: row.created_at,
  };
}

export class ArtifactError extends Error {
  constructor(message: string, public readonly status: 400 | 404 | 409 | 413 = 400) {
    super(message);
  }
}

export function validateArtifactText(content: string, limit = artifactFileLimit) {
  if (content.includes("\0") || Buffer.from(content).toString() !== content) {
    throw new ArtifactError("File harus berupa teks UTF-8 yang valid.");
  }
  const bytes = Buffer.byteLength(content);
  if (bytes > limit) {
    throw new ArtifactError(limit === artifactFileLimit ? "Ukuran file melebihi 200 KB." : "Ukuran source melebihi 5 MB.", 413);
  }
  return bytes;
}

export async function saveArtifact(
  scope: ArtifactScope,
  input: {
    name: string;
    kind: ArtifactKind;
    content: string;
    sourceKey: string;
    baseRevisionId?: string;
    requireBase?: boolean;
    fromSource?: boolean;
  },
  transaction?: typeof sql,
) {
  const bytes = validateArtifactText(input.content, input.fromSource ? sourceArtifactLimit : artifactFileLimit);
  const write = async (db: typeof sql) => {
    await assertOperationOwnership(db, scope);
    const [artifact] = await db<{ id: string }[]>`
      INSERT INTO chat_artifacts (organization_id, user_id, source_key, name, kind)
      VALUES (${scope.orgId}, ${scope.userId}, ${input.sourceKey}, ${input.name}, ${input.kind})
      ON CONFLICT (organization_id, user_id, source_key) DO UPDATE SET updated_at = now()
      RETURNING id`;
    const [latest] = await db<(RevisionRow & { content: string })[]>`
      SELECT * FROM chat_artifact_revisions WHERE artifact_id = ${artifact.id}
      ORDER BY version DESC LIMIT 1`;
    if ((input.requireBase || input.baseRevisionId) && latest?.id !== input.baseRevisionId) {
      throw new ArtifactError("Dokumen sudah berubah. Buka versi terbaru sebelum menyimpan revisi.", 409);
    }
    if (latest?.content === input.content) {
      const result = revisionSummary({ ...latest, name: input.name, kind: input.kind });
      await recordOperationReceipt(db, scope, { kind: "artifact", resourceId: result.revisionId, data: result });
      return result;
    }
    const [revision] = await db<RevisionRow[]>`
      INSERT INTO chat_artifact_revisions (artifact_id, version, content, bytes)
      VALUES (${artifact.id}, ${(latest?.version ?? 0) + 1}, ${input.content}, ${bytes})
      RETURNING id, artifact_id, version, bytes, created_at`;
    const result = revisionSummary({ ...revision, name: input.name, kind: input.kind });
    await recordOperationReceipt(db, scope, { kind: "artifact", resourceId: result.revisionId, data: result });
    return result;
  };
  return transaction ? write(transaction) : withTenant(scope.orgId, scope.userId, write);
}

export async function searchArtifacts(scope: ArtifactScope, query: string, kind?: ArtifactKind) {
  return withTenant(scope.orgId, scope.userId, async (db) => {
    const rows = await db<RevisionRow[]>`
      SELECT r.id, r.artifact_id, r.version, r.bytes, r.created_at, a.name, a.kind
      FROM chat_artifacts a
      CROSS JOIN LATERAL (
        SELECT id, artifact_id, version, bytes, created_at FROM chat_artifact_revisions
        WHERE artifact_id = a.id ORDER BY version DESC LIMIT 1
      ) r
      WHERE a.organization_id = ${scope.orgId} AND a.user_id = ${scope.userId}
        AND strpos(lower(a.name), lower(${query})) > 0
        ${kind ? db`AND a.kind = ${kind}` : db``}
      ORDER BY a.updated_at DESC, a.id LIMIT 60`;
    return rows.map(revisionSummary);
  });
}

export async function openArtifactRevision(scope: ArtifactScope, revisionId: string) {
  return withTenant(scope.orgId, scope.userId, async (db) => {
    const [row] = await db<(RevisionRow & { content: string; source_key: string })[]>`
      SELECT r.*, a.name, a.kind, a.source_key FROM chat_artifact_revisions r
      JOIN chat_artifacts a ON a.id = r.artifact_id
      WHERE a.organization_id = ${scope.orgId} AND a.user_id = ${scope.userId} AND r.id = ${revisionId}`;
    if (!row) throw new ArtifactError("Versi artifact tidak ditemukan atau aksesnya sudah berubah.", 404);
    return { ...revisionSummary(row), content: row.content, sourceKey: row.source_key };
  });
}

export async function loadArtifactReferences(scope: ArtifactScope, references: string[]) {
  if (!references.length) return [];
  const rows = await withTenant(scope.orgId, scope.userId, (db) => db<(RevisionRow & { content: string | null })[]>`
    SELECT r.id, r.artifact_id, r.version, r.bytes, r.created_at, a.name, a.kind,
      CASE WHEN sum(r.bytes) OVER () <= ${artifactContextLimit} THEN r.content END AS content
    FROM chat_artifact_revisions r
    JOIN chat_artifacts a ON a.id = r.artifact_id
    WHERE a.organization_id = ${scope.orgId} AND a.user_id = ${scope.userId}
      AND r.id = ANY(${references}::uuid[])`);
  const byId = new Map(rows.map((row) => [row.id, row]));
  let bytes = 0;
  const ordered = references.map((id) => {
    const row = byId.get(id);
    if (!row) throw new ArtifactError(`Referensi ${id} tidak ditemukan atau aksesnya sudah berubah.`, 404);
    bytes += row.bytes;
    if (bytes > artifactContextLimit) {
      throw new ArtifactError(`Referensi ${row.name} membuat total lampiran melebihi 400 KB.`, 413);
    }
    return row;
  });
  return ordered.map((row) => ({ ...revisionSummary(row), content: row.content! }));
}

export async function loadMessageArtifacts(scope: ArtifactScope, messageIds: string[], transaction?: typeof sql) {
  const links = new Map<string, { references: ReturnType<typeof revisionSummary>[]; artifacts: ReturnType<typeof revisionSummary>[] }>();
  if (!messageIds.length) return links;
  const read = (db: typeof sql) => db<(RevisionRow & { message_id: string; link_kind: "reference" | "output" })[]>`
    SELECT r.id, r.artifact_id, r.version, r.bytes, r.created_at, a.name, a.kind,
      link.message_id, link.kind AS link_kind
    FROM chat_message_artifacts link
    JOIN chat_artifact_revisions r ON r.id = link.revision_id
    JOIN chat_artifacts a ON a.id = r.artifact_id
    JOIN messages m ON m.id = link.message_id
    JOIN conversations c ON c.id = m.conversation_id
    WHERE a.organization_id = ${scope.orgId} AND a.user_id = ${scope.userId}
      AND c.organization_id = a.organization_id AND c.user_id = a.user_id
      AND link.message_id = ANY(${messageIds}::uuid[])
    ORDER BY link.position`;
  const rows = transaction ? await read(transaction) : await withTenant(scope.orgId, scope.userId, read);
  for (const row of rows) {
    const message = links.get(row.message_id) ?? { references: [], artifacts: [] };
    message[row.link_kind === "reference" ? "references" : "artifacts"].push(revisionSummary(row));
    links.set(row.message_id, message);
  }
  return links;
}

export async function linkMessageArtifacts(
  db: typeof sql,
  scope: ArtifactScope,
  messageId: string,
  kind: "reference" | "output",
  revisionIds: string[],
) {
  if (!revisionIds.length) return;
  await db`
    INSERT INTO chat_message_artifacts (message_id, revision_id, kind, position)
    SELECT m.id, r.id, ${kind}, ids.position - 1
    FROM unnest(${revisionIds}::uuid[]) WITH ORDINALITY ids(id, position)
    JOIN chat_artifact_revisions r ON r.id = ids.id
    JOIN chat_artifacts a ON a.id = r.artifact_id
    JOIN messages m ON m.id = ${messageId}
    JOIN conversations c ON c.id = m.conversation_id
    WHERE a.organization_id = ${scope.orgId} AND a.user_id = ${scope.userId}
      AND c.organization_id = a.organization_id AND c.user_id = a.user_id
    ON CONFLICT DO NOTHING`;
}
