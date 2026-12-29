import { sql } from "../db";
import { createDaytonaClient } from "./daytona-sandbox";
import { type LiveScope, publish } from "./live";
import { buildProjectPreview } from "./project-preview";
import { findProject, projectPath, type Project } from "./projects";
import { shellQuote } from "./workspace";

export async function previewFor(s: LiveScope) {
  const standalone = await findProject(s);
  if (standalone) return standalone;
  const [preview] = await sql<
    Project[]
  >`SELECT * FROM coding_previews WHERE conversation_id=${s.conversationId}
    AND organization_id=${s.orgId} AND user_id=${s.userId}`;
  return preview;
}

const collect = `
import os,json,pathlib
root=pathlib.Path.cwd()
files={}
size=0
for directory,dirs,names in os.walk(root):
    dirs[:]=[d for d in dirs if not d.startswith('.') and d not in ('node_modules','dist','vendor','build','coverage')]
    for name in names:
        p=pathlib.Path(directory)/name
        if p.is_symlink() or not p.is_file() or name.startswith('.') or p.suffix.lower() not in ('.html','.css','.js','.mjs','.jsx','.ts','.tsx','.vue','.svelte','.svg') and name not in ('package.json','tsconfig.json'): continue
        if any(x in name.lower() for x in ('secret','credential','private_key')): continue
        size+=p.stat().st_size
        if size>5000000 or len(files)>=300: raise ValueError('project too large')
        files[str(p.relative_to(root))]=p.read_text()
print(json.dumps(files,ensure_ascii=False))
`;

export async function snapshot(s: LiveScope, workspace: string) {
  const sandbox = await createDaytonaClient().get(workspace);
  if (sandbox.state !== "started") await sandbox.start(60);
  const result = await sandbox.process.executeCommand(
    "python3 -c " + shellQuote(collect),
    "/home/daytona/workspace",
    undefined,
    30,
  );
  if (result.exitCode !== 0) throw new Error("Gagal membaca file web.");
  const files: Record<string, string> = JSON.parse(result.result);
  for (const path of Object.keys(files)) projectPath(path);
  if (!Object.hasOwn(files, "index.html")) {
    await sql`DELETE FROM coding_previews WHERE conversation_id=${s.conversationId} AND organization_id=${s.orgId} AND user_id=${s.userId}`;
    await publish(s, "preview.unavailable");
    return;
  }
  const vite =
    /"vite"\s*:/.test(files["package.json"] ?? "") ||
    /src=["'][^"']+\.(jsx|tsx|ts)["']/.test(files["index.html"]!);
  if (!vite)
    for (const path of Object.keys(files))
      if (!/\.(html|css|js|mjs|svg)$/i.test(path)) delete files[path];
  const stack = {
    profile: vite ? "vanilla" : "html",
    label: vite ? "Vite" : "HTML / CSS / JavaScript",
    language: "javascript",
    styling: "css",
    packageManager: vite ? "npm" : "none",
    applicationType: "web",
  };
  const [project] = await sql<
    Project[]
  >`INSERT INTO coding_previews(conversation_id,organization_id,user_id,mode,stack,files,source_workspace,revision)
    VALUES(${s.conversationId},${s.orgId},${s.userId},'repository',${sql.json(stack)},${sql.json(files)},${workspace},1)
    ON CONFLICT(conversation_id) DO UPDATE SET files=excluded.files,stack=excluded.stack,source_workspace=excluded.source_workspace,
    revision=coding_previews.revision+1,build_status='idle',build_attempt=NULL,build_error=NULL,preview_url=NULL,preview_expires_at=NULL,updated_at=now()
    RETURNING *`;
  if (project) await buildProjectPreview(project, false, s.runId);
}

const jobs = new Map<string, { timer: ReturnType<typeof setTimeout>; work?: Promise<void> }>();
export function schedulePreview(s: LiveScope, workspace: string) {
  const previous = jobs.get(s.conversationId);
  if (previous) clearTimeout(previous.timer);
  const job: { timer: ReturnType<typeof setTimeout>; work?: Promise<void> } = {
    timer: setTimeout(() => {
      job.work = Promise.resolve(previous?.work)
        .then(() => snapshot(s, workspace))
        .catch(async () => {
          await publish(s, "preview.failed", {
            message: "Workspace tidak tersedia atau file web gagal dibaca. Coba pulihkan preview.",
          }).catch(() => undefined);
        })
        .finally(() => {
          if (jobs.get(s.conversationId) === job) jobs.delete(s.conversationId);
        });
    }, 600),
    work: previous?.work,
  };
  jobs.set(s.conversationId, job);
}
