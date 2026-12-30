import { describeChanges, type Change, type Contents } from "./changes";
import { cleanupSourcePage, projectBucket, readManifest } from "./project-storage";
import { zipSync, strToU8 } from "fflate";
import { sql } from "../db";
import { planPatch, sliceLines } from "./patch";
import { applyPatchSchema, fileListSchema, fileReadSchema } from "./schemas";
import { type Stack, initialFiles, stacks } from "./stacks";
import { CODING_TOOLS } from "./tools";
import { errorFrom, WorkspaceError } from "./workspace";
import {
  assertOperationOwnership,
  recordOperationReceipt,
} from "../agent-runtime/operation-context";
import { recoveryPauseFrom } from "../agent-runtime/decisions";

type Files = Record<string, string>;
export type ProjectScope = { conversationId: string; userId: string; orgId: string };
export type ProjectMigration = {
  id: string;
  revision: number;
  expiresAt: number;
  stack: Stack;
  brief: string;
};
export type Project = {
  id: string;
  conversation_id: string;
  organization_id: string;
  user_id: string;
  mode: "standalone";
  stack: Stack;
  revision: number;
  files: Files | null;
  source_key: string | null;
  workspace_id: string | null;
  build_status: "idle" | "building" | "ready" | "failed";
  build_error: string | null;
  build_attempt: string | null;
  build_started_at: Date | null;
  preview_url: string | null;
  preview_expires_at: Date | null;
  pending_migration: ProjectMigration | null;
};
export const BUILD_LEASE_SECONDS = 360;

export async function storeSource(id: string, revision: number, files: Files) {
  const bucket = projectBucket();
  if (!bucket) return { files: sql.json(files), key: null };
  const key = `coding-projects/${id}/${revision}-${crypto.randomUUID()}.json`;
  await bucket.client.write(key, JSON.stringify({ projectId: id, revision, files }), {
    type: "application/json",
  });
  return { files: null, key };
}

export async function sweepProjectSourceCleanup() {
  const bucket = projectBucket();
  if (!bucket) return;
  await sql.begin(async (tx) => {
    const [job] = await tx<{ project_id: string }[]>`
      SELECT project_id FROM coding_project_cleanup WHERE retry_at <= now()
      ORDER BY retry_at, project_id LIMIT 1 FOR UPDATE SKIP LOCKED`;
    if (!job) return;
    const [existing] = await tx`SELECT id FROM coding_projects WHERE id=${job.project_id}`;
    if (existing) {
      await tx`DELETE FROM coding_project_cleanup WHERE project_id=${job.project_id}`;
      return;
    }
    let complete: boolean;
    try {
      complete = await cleanupSourcePage(bucket, job.project_id);
    } catch {
      await tx`UPDATE coding_project_cleanup SET retry_at=now() + interval '1 minute' WHERE project_id=${job.project_id}`;
      return;
    }
    if (complete) {
      await tx`DELETE FROM coding_project_cleanup WHERE project_id=${job.project_id}`;
    } else {
      await tx`UPDATE coding_project_cleanup SET retry_at=now() WHERE project_id=${job.project_id}`;
    }
  });
}

export async function readSource(project: Project): Promise<Files> {
  if (project.files !== null) return project.files;
  const bucket = projectBucket();
  if (!bucket || !project.source_key) throw new Error("Penyimpanan source proyek tidak tersedia.");
  if (!project.source_key.startsWith(`coding-projects/${project.id}/${project.revision}-`)) {
    throw new Error("Lokasi source proyek tidak sesuai.");
  }
  const manifest = (await readManifest(bucket, project.source_key)) as {
    projectId?: string;
    revision: number;
    files: Files;
  };
  if (
    manifest.revision !== project.revision ||
    (manifest.projectId && manifest.projectId !== project.id)
  ) {
    throw new Error("Revisi source proyek tidak sesuai.");
  }
  return manifest.files;
}

export async function findProject(scope: ProjectScope, db = sql, lock = false) {
  const [project] = await db<Project[]>`
    SELECT * FROM coding_projects
    WHERE conversation_id=${scope.conversationId} AND user_id=${scope.userId}
      AND organization_id=${scope.orgId} AND mode='standalone'
    ${lock ? db`FOR UPDATE` : db``}`;
  return project;
}

export async function createProject(input: {
  userId: string;
  orgId: string;
  agentId: string;
  prompt: string;
  stack: Stack;
  conversationId?: string;
}) {
  const id = crypto.randomUUID();
  let stored = false;
  try {
    return await sql.begin(async (tx) => {
      await assertOperationOwnership(tx as unknown as typeof sql, input);
      const [conversation] = input.conversationId
        ? await tx<{ id: string }[]>`SELECT id FROM conversations WHERE id=${input.conversationId}
            AND organization_id=${input.orgId} AND user_id=${input.userId} AND agent_id=${input.agentId} FOR UPDATE`
        : await tx<
            { id: string }[]
          >`INSERT INTO conversations (organization_id, agent_id, user_id, title)
            VALUES (${input.orgId}, ${input.agentId}, ${input.userId}, ${input.prompt.slice(0, 60)}) RETURNING id`;
      if (!conversation) throw new WorkspaceError("not_found", "Percakapan tidak ditemukan.");
      const existing = await findProject(
        { ...input, conversationId: conversation.id },
        tx as unknown as typeof sql,
      );
      if (existing) {
        await recordOperationReceipt(tx as unknown as typeof sql, input, {
          kind: "project-create",
          resourceId: existing.id,
          data: { projectId: existing.id, revision: existing.revision },
        });
        return existing;
      }
      stored = true;
      const source = await storeSource(id, 0, initialFiles(input.stack));
      const [project] = await tx<Project[]>`
      INSERT INTO coding_projects (id, conversation_id, organization_id, user_id, stack, files, source_key)
      VALUES (${id}, ${conversation!.id}, ${input.orgId}, ${input.userId}, ${tx.json(input.stack)}, ${source.files}, ${source.key})
      RETURNING *`;
      await recordOperationReceipt(tx as unknown as typeof sql, input, {
        kind: "project-create",
        resourceId: project!.id,
        data: { projectId: project!.id, revision: project!.revision },
      });
      return project!;
    });
  } catch (error) {
    if (stored && process.env.PROJECT_R2_BUCKET) {
      await sql`INSERT INTO coding_project_cleanup (project_id) VALUES (${id}) ON CONFLICT DO NOTHING`.catch(
        () => console.error("Could not enqueue project source cleanup", id),
      );
    }
    throw error;
  }
}

const reserved = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
export function projectPath(path: string) {
  if (
    path.length > 240 ||
    path
      .split("/")
      .some(
        (part) =>
          !/^[\p{L}\p{N}_.@()+ -]+$/u.test(part) ||
          part === "." ||
          part === ".." ||
          part.endsWith(".") ||
          part.endsWith(" ") ||
          part.startsWith(" ") ||
          reserved.test(part) ||
          /^(?:\.git|node_modules|dist)$/i.test(part) ||
          /^\.env(?:\.(?!example$).*)?$/i.test(part),
      )
  ) {
    throw new WorkspaceError("path_outside_workspace", "Path file proyek tidak valid.");
  }
  return path;
}

export function validateFiles(files: Map<string, string>) {
  let bytes = 0;
  const paths = new Map<string, string>();
  for (const [path, content] of files) {
    bytes += Buffer.byteLength(content);
    if (content.includes("\0"))
      throw new WorkspaceError("invalid_input", "File proyek harus berupa teks.");
    const parts = path.split("/");
    for (let index = 1; index <= parts.length; index++) {
      const prefix = parts.slice(0, index).join("/");
      const folded = prefix.normalize("NFC").toLowerCase();
      if (
        (paths.has(folded) && paths.get(folded) !== prefix) ||
        (prefix !== path && files.has(prefix))
      ) {
        throw new WorkspaceError("invalid_input", "Nama file atau folder proyek bertabrakan.");
      }
      paths.set(folded, prefix);
    }
  }
  if (files.size > 300 || bytes > 5_000_000) {
    throw new WorkspaceError("invalid_input", "Proyek dibatasi 300 file dengan total 5 MB.");
  }
}

export function validateStackManifest(stack: Stack, files: Map<string, string>) {
  const { runtime } = stacks[stack.profile];
  if (!runtime) return;
  const manifest = files.get("package.json");
  if (manifest === undefined && runtime === "static") return;
  let dependencies: Record<string, unknown>;
  try {
    const pkg = JSON.parse(manifest ?? "");
    dependencies = {
      ...pkg.dependencies,
      ...pkg.devDependencies,
      ...pkg.peerDependencies,
      ...pkg.optionalDependencies,
    };
  } catch {
    throw new WorkspaceError("invalid_input", "Stack ini memerlukan package.json yang valid.");
  }
  const framework = ["react", "vue", "svelte"].find((name) => name === stack.profile);
  const incompatible = [
    "react",
    "react-dom",
    "vue",
    "svelte",
    "next",
    "nuxt",
    "@sveltejs/kit",
  ].filter((name) => name !== framework && (framework !== "react" || name !== "react-dom"));
  if (
    (framework && !Object.hasOwn(dependencies, framework)) ||
    (runtime === "vite" && !Object.hasOwn(dependencies, "vite")) ||
    incompatible.some((name) => Object.hasOwn(dependencies, name))
  ) {
    throw new WorkspaceError(
      "invalid_input",
      "Dependensi framework harus sesuai dengan stack proyek. Gunakan /migrate untuk mengganti stack.",
    );
  }
}

export function projectMetadata(project: Project, files: Files) {
  const { runtime } = stacks[project.stack.profile];
  const previewSupported = Boolean(runtime && process.env.DAYTONA_API_KEY);
  const previewUrl =
    project.preview_expires_at && project.preview_expires_at.getTime() > Date.now()
      ? project.preview_url
      : null;
  const abandoned =
    project.build_status === "building" &&
    project.build_started_at &&
    Date.now() - project.build_started_at.getTime() >= BUILD_LEASE_SECONDS * 1000;
  return {
    id: project.id,
    mode: project.mode,
    conversationId: project.conversation_id,
    stack: project.stack,
    revision: project.revision,
    runtime,
    previewSupported,
    buildStatus: abandoned ? "idle" : project.build_status,
    buildError: project.build_error,
    previewUrl,
    previewExpiresAt: previewUrl ? project.preview_expires_at : null,
    files: Object.keys(files).sort(),
  };
}

export function projectZip(files: Files) {
  return zipSync(
    Object.fromEntries(
      Object.entries(files).map(([path, content]) => [projectPath(path), strToU8(content)]),
    ),
  );
}

export const projectTools = CODING_TOOLS.filter((tool) =>
  ["apply_patch", "file_list", "file_read"].includes(tool.name),
);

export async function applySourcePatch(files: Map<string, string>, args: unknown) {
  const { ops } = applyPatchSchema.parse(args);
  for (const { path } of ops) projectPath(path);
  const changes = await planPatch(
    "/project",
    ops,
    async (path) => files.get(path.slice(9)) ?? null,
  );
  for (const change of changes) {
    if (change.action === "delete") files.delete(change.rel);
    else files.set(change.rel, change.content!);
  }
  validateFiles(files);
  return changes.map(({ rel, action }) => ({ path: rel, action }));
}

export function readProjectTool(files: Files, name: string, args: unknown) {
  if (name === "file_list") {
    const { path } = fileListSchema.parse(args);
    const prefix = path === "." ? "" : `${projectPath(path)}/`;
    return {
      ok: true,
      data: Object.keys(files)
        .filter((file) => file.startsWith(prefix))
        .sort(),
    };
  }
  if (name === "file_read") {
    const { path, startLine, endLine } = fileReadSchema.parse(args);
    if (!Object.hasOwn(files, projectPath(path)))
      throw new WorkspaceError("not_found", "File tidak ditemukan.");
    const { text, totalLines } = sliceLines(files[path]!, startLine, endLine);
    return {
      ok: true,
      stdout: text.slice(0, 20000),
      truncated: text.length > 20000,
      data: { totalLines },
    };
  }
  throw new WorkspaceError("invalid_input", "Tool ini tidak tersedia untuk proyek standalone.");
}

export function projectToolError(error: unknown) {
  if (recoveryPauseFrom(error)) throw error;
  return JSON.stringify(
    error instanceof WorkspaceError
      ? errorFrom(error)
      : {
          ok: false,
          error: {
            code: "backend_error",
            message: "Gagal membaca atau menyimpan source. Periksa argumen dan coba lagi.",
          },
        },
  );
}

export async function proposeProjectMigration(project: Project, stack: Stack, brief: string) {
  const proposal: ProjectMigration = {
    id: crypto.randomUUID().slice(0, 8),
    revision: project.revision,
    expiresAt: Date.now() + 30 * 60 * 1000,
    stack,
    brief,
  };
  const saved = await sql`
    UPDATE coding_projects SET pending_migration=${sql.json(proposal)}
    WHERE id=${project.id} AND organization_id=${project.organization_id}
      AND user_id=${project.user_id} AND conversation_id=${project.conversation_id}
      AND revision=${project.revision}`;
  return saved.count ? proposal : null;
}

export async function projectMigrationDraft(
  scope: ProjectScope,
  project: Project,
  proposal: ProjectMigration,
) {
  const seed = initialFiles(proposal.stack);
  const draft = new Map(Object.entries(await readSource(project)));
  const previous = new Map(draft);
  if (stacks[proposal.stack.profile].runtime === "vite") {
    for (const path of [
      "vite.config.js",
      "vite.config.ts",
      "vite.config.mjs",
      "vite.config.mts",
      "vite.config.cjs",
      "vite.config.cts",
      "package-lock.json",
      "pnpm-lock.yaml",
      "yarn.lock",
      "bun.lock",
    ]) {
      draft.delete(path);
    }
  }
  for (const [path, content] of Object.entries(seed)) draft.set(path, content);
  let files = draft;
  let patchFailed = false;
  return {
    appliedFiles: () =>
      [...new Set([...previous.keys(), ...files.keys()])]
        .map((path) => ({
          path,
          before: previous.get(path) ?? null,
          after: files.get(path) ?? null,
        }))
        .filter(({ before, after }) => before !== after),
    async runTool(name: string, args: unknown) {
      try {
        if (name === "apply_patch") {
          const candidate = new Map(files);
          const changes = await applySourcePatch(candidate, args);
          if (changes.some(({ path }) => path === "package.json")) {
            validateStackManifest(proposal.stack, candidate);
          }
          files = candidate;
          patchFailed = false;
          return JSON.stringify({ ok: true, data: { staged: true, changes } });
        }
        return JSON.stringify(readProjectTool(Object.fromEntries(files), name, args));
      } catch (error) {
        if (name === "apply_patch") patchFailed = true;
        return projectToolError(error);
      }
    },
    async commit(signal: AbortSignal) {
      const changed =
        files.size !== draft.size ||
        [...files].some(([path, content]) => draft.get(path) !== content);
      if (!changed || patchFailed) {
        return "Agent belum menyiapkan perubahan yang lengkap. Proyek masih memakai stack sebelumnya.";
      }
      const runtime = stacks[proposal.stack.profile].runtime;
      if ((runtime && !files.has("index.html")) || !files.has("README.md")) {
        return "Draft migrasi belum memiliki file yang diperlukan. Proyek masih memakai stack sebelumnya.";
      }
      try {
        validateStackManifest(proposal.stack, files);
      } catch (error) {
        if (error instanceof WorkspaceError) return error.message;
        throw error;
      }
      return sql.begin(async (tx) => {
        const current = await findProject(scope, tx as unknown as typeof sql, true);
        if (
          signal.aborted ||
          !current ||
          current.revision !== proposal.revision ||
          current.pending_migration?.id !== proposal.id ||
          current.pending_migration.expiresAt <= Date.now()
        ) {
          return "Migrasi tidak dapat disimpan. Buat usulan baru untuk revisi terkini.";
        }
        const revision = current.revision + 1;
        const source = await storeSource(current.id, revision, Object.fromEntries(files));
        if (signal.aborted) return "Migrasi dihentikan. Proyek masih memakai stack sebelumnya.";
        await tx`
          UPDATE coding_projects SET stack=${tx.json(proposal.stack)}, files=${source.files},
            source_key=${source.key}, revision=${revision}, pending_migration=NULL, build_status='idle',
            build_error=NULL, preview_url=NULL, preview_expires_at=NULL, updated_at=now(), build_attempt=NULL
          WHERE id=${current.id} AND organization_id=${scope.orgId} AND user_id=${scope.userId}
            AND conversation_id=${scope.conversationId}`;
        return null;
      });
    },
  };
}

export function projectToolRunner(
  scope: ProjectScope,
  startingRevision: number,
  onChanges?: (changes: Change[], files: Contents[]) => Promise<void>,
) {
  let expectedRevision = startingRevision;
  return async (name: string, args: unknown): Promise<string> => {
    try {
      if (name === "apply_patch") {
        let applied: Change[] = [];
        let contents: Contents[] = [];
        const data = await sql.begin(async (tx) => {
          await assertOperationOwnership(tx as unknown as typeof sql, scope);
          const project = await findProject(scope, tx as unknown as typeof sql, true);
          if (!project || project.revision !== expectedRevision) {
            throw new WorkspaceError(
              "patch_conflict",
              "Revisi proyek berubah. Kirim ulang instruksi Anda.",
            );
          }
          const files = new Map(Object.entries(await readSource(project)));
          const before = new Map(files);
          const changes = await applySourcePatch(files, args);
          contents = changes.map(({ path }) => ({
            path,
            before: before.get(path) ?? null,
            after: files.get(path) ?? null,
          }));
          applied = describeChanges(contents).changes;
          if (changes.some(({ path }) => path === "package.json")) {
            validateStackManifest(project.stack, files);
          }
          const revision = project.revision + 1;
          const source = await storeSource(project.id, revision, Object.fromEntries(files));
          await tx`
            UPDATE coding_projects SET files=${source.files}, source_key=${source.key},
              revision=${revision}, pending_migration=NULL, build_status='idle', build_error=NULL,
              preview_url=NULL, preview_expires_at=NULL, updated_at=now(), build_attempt=NULL
            WHERE id=${project.id} AND organization_id=${project.organization_id}
              AND user_id=${project.user_id} AND conversation_id=${project.conversation_id}`;
          const result = { revision, changes };
          await recordOperationReceipt(tx as unknown as typeof sql, scope, {
            kind: "project-patch",
            resourceId: project.id,
            data: { projectId: project.id, ...result },
          });
          return result;
        });
        expectedRevision = data.revision;
        await onChanges?.(applied, contents);
        return JSON.stringify({ ok: true, data });
      }
      const project = await findProject(scope);
      if (!project) throw new WorkspaceError("not_found", "Proyek tidak ditemukan.");
      return JSON.stringify(readProjectTool(await readSource(project), name, args));
    } catch (error) {
      return projectToolError(error);
    }
  };
}
