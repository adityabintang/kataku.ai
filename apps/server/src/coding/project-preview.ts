import { publish, terminal, type LiveScope } from "./live";
import { streamCommand } from "./session";
import { DaytonaError, type Sandbox } from "@daytona/sdk";
import { sql } from "../db";
import { createDaytonaClient, createTaskSandbox, frontendSnapshotImage } from "./daytona-sandbox";
import {
  BUILD_LEASE_SECONDS,
  type Project,
  projectMetadata,
  projectPath,
  readSource,
} from "./projects";
import { stacks } from "./stacks";
import { sanitizeOutput } from "./workspace";

const port = 4173;
const previewSeconds = 600;
const root = "/tmp/kataku-project";
const session = "kataku-preview";
const server = "/tmp/kataku-preview.py";
const serverCode = `
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from functools import partial
from pathlib import Path
import sys

class PreviewHandler(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        super().end_headers()

    def list_directory(self, path):
        self.send_error(404)

    def send_head(self):
        if any(part.startswith('.') or part.lower() in ("node_modules","__pycache__") for part in Path(self.translate_path(self.path)).relative_to(self.directory).parts):
            self.send_error(404)
            return None
        path = Path(self.translate_path(self.path)).resolve()
        if not path.is_relative_to(Path(self.directory).resolve()):
            self.send_error(404)
            return None
        return super().send_head()

ThreadingHTTPServer(("0.0.0.0", ${port}), partial(PreviewHandler, directory=sys.argv[1])).serve_forever()
`;

async function ready(sandbox: Sandbox) {
  const result = await sandbox.process.executeCommand(
    `curl --silent --fail --retry 5 --retry-connrefused --max-time 2 http://127.0.0.1:${port}/ -o /dev/null`,
    undefined,
    undefined,
    15,
  );
  return result.exitCode === 0;
}

export async function buildProjectPreview(
  project: Project,
  refresh = false,
  runId?: string | null,
) {
  const table = sql("source_workspace" in project ? "coding_previews" : "coding_projects");
  const scope: LiveScope = {
    orgId: project.organization_id,
    userId: project.user_id,
    conversationId: project.conversation_id,
    runId,
  };
  const announce = (kind: string) =>
    publish(scope, "preview." + kind, { revision: project.revision }).catch(() => undefined);
  const files = await readSource(project);
  const metadata = projectMetadata(project, files);
  if (!metadata.previewSupported || !Object.hasOwn(files, "index.html")) return "unavailable";
  if (metadata.previewUrl && !refresh) return "ready";
  const attempt = crypto.randomUUID();
  const [claim] = await sql<{ id: string }[]>`
    UPDATE ${table} SET build_status='building', build_error=NULL, build_attempt=${attempt},
      build_started_at=now(), updated_at=now()
    WHERE id=${project.id} AND organization_id=${project.organization_id}
      AND user_id=${project.user_id} AND conversation_id=${project.conversation_id}
      AND revision=${project.revision}
      AND (build_status <> 'building' OR build_started_at < now() - make_interval(secs => ${BUILD_LEASE_SECONDS}))
      AND (${refresh} OR preview_expires_at IS NULL OR preview_expires_at <= now())
    RETURNING id`;
  if (!claim) return "building";

  await announce("building");
  let sandbox: Sandbox | undefined;
  try {
    const daytona = createDaytonaClient();
    const runtime = stacks[project.stack.profile].runtime;
    if (project.workspace_id) {
      const existing = await daytona.get(project.workspace_id).catch(() => null);
      if (
        project.build_status === "ready" &&
        existing?.state === "started" &&
        (await ready(existing))
      ) {
        sandbox = existing;
      } else {
        await existing?.delete(30).catch(() => undefined);
      }
    }
    if (!sandbox) {
      const environment =
        runtime === "vite"
          ? process.env.DAYTONA_FRONTEND_SNAPSHOT || frontendSnapshotImage()
          : process.env.DAYTONA_SNAPSHOT || "daytona-small";
      const options = {
        taskId: project.conversation_id,
        userId: project.user_id,
        autoStopMinutes: 15,
        ephemeral: true,
      };
      sandbox = await createTaskSandbox(daytona, environment, options);
      if (runtime === "vite" && typeof environment === "string") {
        const probe = await sandbox.process.executeCommand(
          "test -x /opt/kataku-frontend/node_modules/.bin/vite",
        );
        if (probe.exitCode !== 0) {
          await sandbox.delete(30);
          sandbox = undefined;
          await publish(scope, "log.stdout", {
            task: "vite build",
            text: "Vite belum tersedia di snapshot. Menyiapkan image frontend Kataku.\n",
          });
          sandbox = await createTaskSandbox(daytona, frontendSnapshotImage(), options);
        }
      }
      try {
        await sandbox.updateNetworkSettings({ networkBlockAll: true });
      } catch (error) {
        if (
          !(error instanceof DaytonaError) ||
          !error.message.startsWith(
            "Network access is restricted and cannot be overridden at the sandbox level.",
          )
        )
          throw error;
      }
      const upload = Object.entries(files).map(([path, content]) => ({
        source: Buffer.from(content, "utf8"),
        destination: `${root}/${projectPath(path)}`,
      }));
      upload.push({ source: Buffer.from(serverCode), destination: server });
      await sandbox.fs.uploadFiles(upload);
      if (runtime === "vite") {
        const log = terminal(scope, "vite build");
        const build = await streamCommand(
          sandbox,
          "ln -s /opt/kataku-frontend/node_modules node_modules && /opt/kataku-frontend/node_modules/.bin/vite build",
          root,
          90000,
          log.chunk,
        ).finally(log.flush);
        await publish(scope, "command.exit", { task: "vite build", exitCode: build.exitCode });
        if (build.exitCode !== 0)
          throw new Error(sanitizeOutput(build.result, 2500).text || "Build Vite gagal.");
      }
      await sandbox.process.createSession(session);
      await sandbox.process.executeSessionCommand(session, {
        command: `python3 ${server} ${runtime === "vite" ? `${root}/dist` : root}`,
        runAsync: true,
      });
      if (!(await ready(sandbox))) throw new Error("Server preview gagal merespons.");
    }
    const previousExpiry = project.preview_expires_at;
    const reusableUrl =
      sandbox.id === project.workspace_id &&
      previousExpiry &&
      previousExpiry.getTime() - Date.now() > 30_000
        ? metadata.previewUrl
        : null;
    const url = reusableUrl ?? (await sandbox.getSignedPreviewUrl(port, previewSeconds)).url;
    const expiresAt = reusableUrl
      ? previousExpiry!
      : new Date(Date.now() + (previewSeconds - 10) * 1000);
    if (new URL(url).protocol !== "https:") throw new Error("URL preview Daytona tidak valid.");
    const saved = await sql`
      UPDATE ${table} SET workspace_id=${sandbox.id}, build_status='ready', build_attempt=NULL,
        preview_url=${url}, preview_expires_at=${expiresAt},
        updated_at=now()
      WHERE id=${project.id} AND organization_id=${project.organization_id}
        AND user_id=${project.user_id} AND conversation_id=${project.conversation_id}
        AND build_attempt=${attempt}`;
    if (!saved.count) {
      await sandbox.delete(30).catch(() => undefined);
      return "building";
    }
    await announce("ready");
    return "ready";
  } catch (error) {
    await sandbox?.delete(30).catch(() => undefined);
    const message =
      error instanceof Error ? sanitizeOutput(error.message, 2500).text : "Preview gagal dibuat.";
    await sql`
      UPDATE ${table} SET workspace_id=NULL, build_status='failed', build_attempt=NULL,
        preview_url=NULL, preview_expires_at=NULL, build_error=${message}, updated_at=now()
      WHERE id=${project.id} AND organization_id=${project.organization_id}
        AND user_id=${project.user_id} AND conversation_id=${project.conversation_id}
        AND build_attempt=${attempt}`;
    await announce("failed");
    return "failed";
  }
}
