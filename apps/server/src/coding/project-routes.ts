import { sql } from "../db";
import { previewFor, snapshot } from "./chat-preview";
import { type Context, Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { getOwnedAgent, requireAuth, requireOrg } from "../auth";
import { getApiKey } from "../engine";
import { registry } from "../llm";
import { buildProjectPreview } from "./project-preview";
import {
  BUILD_LEASE_SECONDS,
  createProject,
  projectMetadata,
  projectPath,
  projectZip,
  readSource,
} from "./projects";
import { resolveStack, stacks } from "./stacks";

export const projectRoutes = new Hono();
const conversationPath = "/api/conversations/:id/project";
const scope = (c: Context) => ({
  conversationId: c.req.param("id")!,
  userId: c.get("user").id,
  orgId: c.get("orgId"),
});
const projectFor = (c: Context) =>
  z.uuid().safeParse(c.req.param("id")).success ? previewFor(scope(c)) : undefined;

projectRoutes.get("/api/coding/stacks", requireAuth, requireOrg, (c) => {
  return c.json({
    stacks: Object.entries(stacks).map(([id, { label, runtime }]) => ({
      id,
      label,
      runtime,
      previewSupported: Boolean(runtime && process.env.DAYTONA_API_KEY),
    })),
  });
});

projectRoutes.post("/api/agents/:id/projects", requireAuth, requireOrg, async (c) => {
  const parsed = z
    .object({ prompt: z.string().trim().min(1).max(30000) })
    .safeParse(await c.req.json().catch(() => null));
  if (!parsed.success || !z.uuid().safeParse(c.req.param("id")).success) {
    return c.json({ error: "Isi instruksi proyek, maksimal 30.000 karakter." }, 400);
  }
  const userId = c.get("user").id;
  const orgId = c.get("orgId");
  const agent = await getOwnedAgent(userId, orgId, c.req.param("id")!);
  if (!agent) return c.json({ error: "Agent tidak ditemukan." }, 404);
  const provider = agent.model_config?.provider ?? "custom";
  const apiKey = await getApiKey(orgId, agent.id, provider);
  if (!apiKey) return c.json({ error: "Pasang kunci API provider di pengaturan agent." }, 409);
  let resolved: Awaited<ReturnType<typeof resolveStack>>;
  try {
    resolved = await resolveStack(
      registry.get(provider),
      apiKey,
      agent.model_config?.model ?? "",
      agent.model_config?.baseUrl,
      parsed.data.prompt,
    );
  } catch {
    return c.json(
      { error: "Pemilihan stack gagal. Periksa pengaturan provider, lalu coba lagi." },
      502,
    );
  }
  if ("clarification" in resolved) return c.json({ clarification: resolved.clarification });
  const project = await createProject({
    userId,
    orgId,
    agentId: agent.id,
    stack: resolved.stack,
    prompt: parsed.data.prompt,
  });
  return c.json({ project: projectMetadata(project, await readSource(project)) }, 201);
});

projectRoutes.use(`${conversationPath}/*`, requireAuth, requireOrg);

projectRoutes.get(conversationPath, async (c) => {
  const project = await projectFor(c);
  if (!project) return c.json({ error: "Proyek tidak ditemukan." }, 404);
  c.header("Cache-Control", "no-store");
  return c.json({ project: projectMetadata(project, await readSource(project)) });
});

projectRoutes.get(`${conversationPath}/file`, async (c) => {
  const project = await projectFor(c);
  if (!project) return c.json({ error: "Proyek tidak ditemukan." }, 404);
  const path = c.req.query("path") ?? "";
  try {
    projectPath(path);
  } catch {
    return c.json({ error: "Path file tidak valid." }, 400);
  }
  const files = await readSource(project);
  if (!Object.hasOwn(files, path)) return c.json({ error: "File tidak ditemukan." }, 404);
  c.header("Cache-Control", "no-store");
  return c.json({ path, content: files[path], revision: project.revision });
});

projectRoutes.get(`${conversationPath}/download`, async (c) => {
  const project = await projectFor(c);
  if (!project) return c.json({ error: "Proyek tidak ditemukan." }, 404);
  const zip = projectZip(await readSource(project));
  return c.body(Uint8Array.from(zip).buffer, 200, {
    "Content-Type": "application/zip",
    "Cache-Control": "no-store",
    "Content-Disposition": `attachment; filename="kataku-${project.id}.zip"`,
  });
});

projectRoutes.post(`${conversationPath}/preview`, async (c) => {
  const project = await projectFor(c);
  if (!project) return c.json({ error: "Proyek tidak ditemukan." }, 404);
  const metadata = projectMetadata(project, await readSource(project));
  if (!metadata.previewSupported || !metadata.files.includes("index.html")) {
    return c.json({ error: "Preview belum tersedia untuk proyek ini." }, 409);
  }
  const body = await c.req.json().catch(() => null);
  void buildProjectPreview(project, body?.refresh === true).catch((error) => {
    console.error(
      "Project preview failed",
      project.id,
      error instanceof Error ? error.name : "unknown",
    );
  });
  return c.json({ accepted: true }, 202);
});

projectRoutes.get(`${conversationPath}/events`, async (c) => {
  const initial = await projectFor(c);
  if (!initial) return c.json({ error: "Proyek tidak ditemukan." }, 404);
  const owner = scope(c);
  c.header("Cache-Control", "no-store");
  return streamSSE(c, async (stream) => {
    let project = initial;
    let last = "";
    for (let ticks = 0; !stream.aborted && ticks < 60; ticks++) {
      const leaseExpired =
        project.build_started_at &&
        Date.now() - project.build_started_at.getTime() >= BUILD_LEASE_SECONDS * 1000;
      const fingerprint = JSON.stringify([
        project.revision,
        project.build_status,
        project.preview_url,
        leaseExpired,
      ]);
      if (last !== fingerprint) {
        await stream.writeSSE({
          event: "project",
          data: JSON.stringify(projectMetadata(project, await readSource(project))),
        });
        last = fingerprint;
      } else if (ticks % 5 === 0) {
        await stream.writeSSE({ event: "ping", data: "" });
      }
      await stream.sleep(1000);
      if (stream.aborted) break;
      const next = await previewFor(owner);
      if (!next) break;
      project = next;
    }
  });
});

projectRoutes.get("/api/conversations/:id/preview", requireAuth, requireOrg, async (c) => {
  const p = await projectFor(c);
  c.header("Cache-Control", "no-store");
  return c.json({ project: p ? projectMetadata(p, await readSource(p)) : null });
});
projectRoutes.post("/api/conversations/:id/preview", requireAuth, requireOrg, async (c) => {
  const s = scope(c);
  const project = await projectFor(c);
  if (project && !("source_workspace" in project)) {
    void buildProjectPreview(project, true).catch(() => undefined);
  } else {
    const [row] =
      await sql`SELECT workspace_id FROM shell_approvals WHERE conversation_id=${s.conversationId}
      AND organization_id=${s.orgId} AND user_id=${s.userId} AND tool_name='apply_patch' AND status='executed'
      AND workspace_id IS NOT NULL ORDER BY executed_at DESC LIMIT 1`;
    if (!row) return c.json({ error: "Workspace tidak ditemukan." }, 404);
    try {
      await snapshot(s, row.workspace_id);
    } catch {
      return c.json(
        { error: "Workspace tidak dapat dibuka. Buat ulang file untuk memulai preview." },
        409,
      );
    }
    if (!(await projectFor(c)))
      return c.json({ error: "Preview memerlukan index.html di folder utama." }, 409);
  }
  return c.json({ accepted: true }, 202);
});
projectRoutes.get("/api/shell-approvals/:id/diff", requireAuth, requireOrg, async (c) => {
  const rows =
    await sql`SELECT stage,changes FROM coding_file_changes WHERE approval_id=${c.req.param("id")!}
    AND user_id=${c.get("user").id} AND organization_id=${c.get("orgId")} ORDER BY id DESC LIMIT 2`;
  return c.json({ diffs: rows });
});

projectRoutes.get("/api/conversations/:id/coding-stream", requireAuth, requireOrg, async (c) => {
  const s = scope(c);
  const [owned] =
    await sql`SELECT id FROM conversations WHERE id=${s.conversationId} AND user_id=${s.userId} AND organization_id=${s.orgId}`;
  if (!owned) return c.json({ error: "Percakapan tidak ditemukan." }, 404);
  let cursor = c.req.query("after") ?? "0";
  if (!/^\d{1,18}$/.test(cursor)) return c.json({ error: "Cursor tidak valid." }, 400);
  c.header("Cache-Control", "no-store");
  c.header("X-Accel-Buffering", "no");
  const read =
    () => sql`SELECT seq::text AS id,run_id AS "runId",kind,payload FROM coding_run_events
    WHERE conversation_id=${s.conversationId} AND user_id=${s.userId} AND organization_id=${s.orgId}
    AND seq>${cursor} ORDER BY seq LIMIT 100`;
  if (c.req.query("poll") === "1") return c.json({ events: await read() });
  return streamSSE(c, async (stream) => {
    for (let i = 0; !stream.aborted && i < 150; i++) {
      const rows = await read();
      for (const row of rows) {
        await stream.writeSSE({ id: row.id, event: row.kind, data: JSON.stringify(row) });
        cursor = row.id;
      }
      if (!rows.length && i % 10 === 0) await stream.writeSSE({ event: "ping", data: "{}" });
      if (rows.length < 100) await stream.sleep(400);
    }
  });
});
