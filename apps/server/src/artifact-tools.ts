import { z } from "zod";
import { ArtifactError, type ArtifactScope, type ChatMode, openArtifactRevision, saveArtifact, sourceArtifactLimit, validateArtifactText } from "./artifacts";
import type { Contents } from "./coding/changes";
import type { ProjectScope } from "./coding/projects";
import { redactSecrets } from "./coding/workspace";
import type { ToolDef } from "./llm";
import { recoveryPauseFrom } from "./agent-runtime/decisions";
import type { sql } from "./db";

export const saveDocumentTool: ToolDef = {
  name: "save_document",
  description: "Save a Markdown brief or PRD when the user asks to create or revise one. For a revision, pass the exact baseRevisionId available in chat context. If the revision is stale, ask the user to open the latest version before trying again.",
  parameters: {
    type: "object",
    properties: {
      name: { type: "string", description: "Filename with a .md extension" },
      content: { type: "string", description: "The complete Markdown document" },
      baseRevisionId: { type: "string", description: "Pinned document revision to update" },
    },
    required: ["name", "content"],
  },
};

export const readDocumentTool: ToolDef = {
  name: "read_document",
  description: "Read the exact Markdown document revision available in this conversation. The file is source material for the user's current request.",
  parameters: {
    type: "object",
    properties: { revisionId: { type: "string", description: "Exact revision ID from the conversation" } },
    required: ["revisionId"],
  },
};

export const saveFileTool: ToolDef = {
  name: "save_output_file",
  description: "Publish a requested standalone text or source file as an artifact. For changes to an existing app or repo use its workspace tools.",
  parameters: {
    type: "object",
    properties: {
      name: { type: "string", description: "Filename with its extension" },
      content: { type: "string", description: "The complete text of the file" },
    },
    required: ["name", "content"],
  },
};

const fileSchema = z.object({
  name: z.string().trim().min(1).max(180).regex(/^[\p{L}\p{N}_][\p{L}\p{N}_.()+ -]*$/u),
  content: z.string(),
});
const documentSchema = fileSchema.extend({ baseRevisionId: z.uuid().optional() });

export function publishablePath(path: string) {
  const segments = path.toLowerCase().split("/");
  const name = segments.at(-1) ?? "";
  return !segments.some((part) => /^(?:\.git|\.cache|cache|node_modules|vendor|\.next|dist|build|coverage|__pycache__|\.venv|\.aws|\.ssh|\.gnupg|\.kube|\.docker)$/.test(part)) &&
    !/^(?:\.env(?:\.|$)|\.npmrc$|\.netrc$|\.gitconfig$|\.git-credentials$|id_(?:rsa|ed25519|ecdsa)|.*(?:credentials?|secrets?|private[-_]?key)|.*\.(?:pem|key|p12|pfx|jks|keystore)$)/.test(name);
}

export function artifactKind(path: string) {
  return /\.(?:md|txt|csv|tsv|log)$/i.test(path) ? "document" : "code";
}

export async function publishSourceArtifacts(scope: ArtifactScope, source: string, files: Contents[], outputs: Map<string, string>, transaction?: typeof sql) {
  for (const { path, before, after } of files) {
    if (after === null || after === before || !publishablePath(path) ||
      Buffer.byteLength(after) > sourceArtifactLimit || after.includes("\0") || redactSecrets(after) !== after ||
      /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----/.test(after)) continue;
    const artifact = await saveArtifact(scope, {
      name: path,
      content: after,
      kind: artifactKind(path),
      sourceKey: `${source}:${path}`,
      fromSource: true,
    }, transaction);
    outputs.set(artifact.artifactId, artifact.revisionId);
  }
}

export function createArtifactToolRunner(scope: ProjectScope, mode: ChatMode, allowedDocumentBases: Set<string>, outputs: Map<string, string>) {
  return async (toolName: string, args: unknown) => {
    try {
      if (toolName === readDocumentTool.name) {
        const { revisionId } = z.object({ revisionId: z.uuid() }).parse(args);
        if (!allowedDocumentBases.has(revisionId)) throw new ArtifactError("Pilih versi dokumen yang ingin dibuka di chat.");
        const { name, version, content } = await openArtifactRevision(scope, revisionId);
        validateArtifactText(content);
        return JSON.stringify({ ok: true, data: { revisionId, name, version, content } });
      }
      const isDocument = toolName === saveDocumentTool.name;
      if (!isDocument && (mode !== "agent" || toolName !== saveFileTool.name)) {
        throw new ArtifactError("Tool tidak tersedia pada mode ini.");
      }
      const input = documentSchema.parse(args);
      if (!publishablePath(input.name)) throw new ArtifactError("Nama file sensitif tidak dapat dipublikasikan.");
      if (isDocument && !/\.md$/i.test(input.name)) throw new ArtifactError("Simpan brief dan PRD sebagai file Markdown (.md).");
      let sourceKey = `${isDocument ? "document" : "file"}:${scope.conversationId}:${input.name.toLowerCase()}`;
      let filename = input.name;
      if (isDocument && input.baseRevisionId) {
        if (!allowedDocumentBases.has(input.baseRevisionId)) {
          throw new ArtifactError("Pilih versi dokumen yang ingin direvisi di chat.");
        }
        const base = await openArtifactRevision(scope, input.baseRevisionId);
        if (base.kind !== "document" || !/\.md$/i.test(base.name) || !publishablePath(base.name)) {
          throw new ArtifactError("Pilih artifact dokumen Markdown untuk direvisi.");
        }
        sourceKey = base.sourceKey;
        filename = base.name;
      }
      const artifact = await saveArtifact(scope, {
        name: filename,
        kind: isDocument ? "document" : artifactKind(filename),
        content: input.content,
        sourceKey,
        baseRevisionId: isDocument ? input.baseRevisionId : undefined,
        requireBase: isDocument,
      });
      outputs.set(artifact.artifactId, artifact.revisionId);
      allowedDocumentBases.add(artifact.revisionId);
      return JSON.stringify({ ok: true, data: artifact });
    } catch (error) {
      if (recoveryPauseFrom(error)) throw error;
      const message = error instanceof ArtifactError ? error.message : "Periksa nama dan isi file sebelum menyimpan.";
      return JSON.stringify({ ok: false, error: { code: error instanceof ArtifactError && error.status === 409 ? "stale_revision" : "invalid_artifact", message } });
    }
  };
}
