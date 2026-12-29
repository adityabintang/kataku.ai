import { ChangeList, type LiveEvent } from "./CodingLive";
import { common, createLowlight } from "lowlight";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { api } from "./api";

export type CodingProject = {
  id: string;
  conversationId: string;
  stack: { label: string };
  revision: number;
  runtime: string | null;
  previewSupported: boolean;
  buildStatus: "idle" | "building" | "ready" | "failed";
  buildError: string | null;
  previewUrl: string | null;
  previewExpiresAt: string | null;
  files: string[];
};

export function useCodingProject(conversationId: string | null, orgId: string) {
  const [latest, setLatest] = useState<CodingProject | null>(null);
  useEffect(() => {
    if (!conversationId || !orgId) return;
    const events = new EventSource(
      `/api/conversations/${conversationId}/project/events?organizationId=${encodeURIComponent(orgId)}`,
    );
    events.addEventListener("project", (event: MessageEvent<string>) =>
      setLatest(JSON.parse(event.data)),
    );
    return () => events.close();
  }, [conversationId, orgId]);
  return latest?.conversationId === conversationId ? latest : null;
}

type FileNode = { label: string; path: string; children?: Map<string, FileNode> };
function fileTree(paths: string[]) {
  const root = new Map<string, FileNode>();
  for (const path of paths) {
    const parts = path.split("/");
    let parent = root;
    for (const [index, label] of parts.entries()) {
      if (index === parts.length - 1) {
        parent.set(label, { label, path });
      } else {
        const children = parent.get(label)?.children ?? new Map();
        parent.set(label, { label, path: parts.slice(0, index + 1).join("/"), children });
        parent = children;
      }
    }
  }
  return root;
}

function Tree({
  nodes,
  selected,
  select,
}: {
  nodes: Map<string, FileNode>;
  selected: string;
  select: (path: string) => void;
}) {
  const sorted = [...nodes.values()].sort(
    (a, b) =>
      Number(Boolean(b.children)) - Number(Boolean(a.children)) || a.label.localeCompare(b.label),
  );
  return (
    <ul>
      {sorted.map((node) => (
        <li key={node.path}>
          {node.children ? (
            <details>
              <summary>{node.label}</summary>
              <Tree nodes={node.children} selected={selected} select={select} />
            </details>
          ) : (
            <button
              type="button"
              aria-current={selected === node.path ? "true" : undefined}
              onClick={() => select(node.path)}
            >
              {node.label}
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

const languages: Record<string, string> = {
  js: "javascript",
  jsx: "javascript",
  ts: "typescript",
  tsx: "typescript",
  html: "xml",
  vue: "xml",
  svelte: "xml",
  svg: "xml",
  css: "css",
  json: "json",
  md: "markdown",
  py: "python",
  php: "php",
  rs: "rust",
  go: "go",
  java: "java",
  yml: "yaml",
  yaml: "yaml",
  sh: "bash",
};
const highlighter = createLowlight(common);
type HighlightNode = ReturnType<typeof highlighter.highlight>["children"][number];

function renderCode(node: HighlightNode, index: number): ReactNode {
  if (node.type === "text") return node.value;
  if (node.type === "element") {
    const classes = node.properties.className;
    return (
      <span key={index} className={Array.isArray(classes) ? classes.join(" ") : undefined}>
        {node.children.map(renderCode)}
      </span>
    );
  }
  return null;
}

export default function ProjectPanel({
  project,
  events,
  orgId,
  sending,
  close,
}: {
  events: LiveEvent[];
  project: CodingProject;
  orgId: string;
  sending: boolean;
  close: () => void;
}) {
  const [tab, setTab] = useState<"preview" | "files" | "changes">("preview");
  const [mobile, setMobile] = useState(false);
  const [selected, setSelected] = useState("");
  const [source, setSource] = useState<{ path: string; content: string; revision: number } | null>(
    null,
  );
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const [width, setWidth] = useState(420);
  const [pending, setPending] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const panel = useRef<HTMLElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const requested = useRef("");
  const base = `/api/conversations/${project.conversationId}/project`;
  const preview = project.previewSupported && tab === "preview";
  const canBuild = project.previewSupported && project.files.includes("index.html");
  const displayPath = project.files.includes(selected)
    ? selected
    : project.files.includes("README.md")
      ? "README.md"
      : (project.files[0] ?? "");
  const tree = useMemo(() => fileTree(project.files), [project.files]);
  const buildState = project.buildStatus;
  const previewUrl = project.previewUrl;
  const frameUrl = previewUrl && URL.canParse(previewUrl) ? new URL(previewUrl) : null;
  const isolated = frameUrl?.protocol === "https:" && frameUrl.origin !== window.location.origin;
  const expiresAt = project.previewExpiresAt;

  useEffect(() => {
    closeButton.current?.focus();
  }, []);

  useEffect(() => {
    if (!preview || sending || !canBuild || buildState === "failed" || buildState === "building")
      return;
    const key = `${project.revision}/${expiresAt ?? ""}`;
    if (requested.current === key) return;
    const timer = window.setTimeout(
      () => {
        requested.current = key;
        setPending(true);
        api(`${base}/preview`, { method: "POST" })
          .catch((err: Error) => setError(err.message))
          .finally(() => setPending(false));
      },
      previewUrl && expiresAt ? Math.max(350, Date.parse(expiresAt) - Date.now() + 300) : 350,
    );
    return () => window.clearTimeout(timer);
  }, [base, buildState, canBuild, expiresAt, preview, previewUrl, project.revision, sending]);

  useEffect(() => {
    if (tab === "changes" || preview || !displayPath) return;
    const controller = new AbortController();
    setError("");
    api<{ path: string; content: string; revision: number }>(
      `${base}/file?path=${encodeURIComponent(displayPath)}&revision=${project.revision}`,
      { signal: controller.signal },
    )
      .then((file) => {
        if (!controller.signal.aborted) setSource(file);
      })
      .catch((err: Error) => {
        if (!controller.signal.aborted) setError(err.message);
      });
    return () => controller.abort();
  }, [base, displayPath, preview, project.revision, tab]);

  const content =
    source?.path === displayPath && source.revision === project.revision
      ? source.content
      : undefined;
  const highlighted = useMemo(() => {
    const extension = displayPath.split(".").pop() ?? "";
    const language = Object.hasOwn(languages, extension) ? languages[extension] : undefined;
    return language && highlighter.registered(language) && content && content.length < 100_000
      ? highlighter.highlight(language, content).children.map(renderCode)
      : null;
  }, [content, displayPath]);

  async function refresh() {
    setError("");
    setPending(true);
    try {
      await api(`${base}/preview`, { method: "POST", body: JSON.stringify({ refresh: true }) });
      setReload((value) => value + 1);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setPending(false);
    }
  }

  async function download() {
    setDownloading(true);
    setError("");
    try {
      const response = await fetch(`${base}/download`, { headers: { "X-Organization-Id": orgId } });
      if (!response.ok) throw new Error("Unduhan ZIP gagal. Coba lagi.");
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = `kataku-${project.id}.zip`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setDownloading(false);
    }
  }

  return (
    <aside
      id="coding-project-panel"
      className="coding-project-panel"
      ref={panel}
      aria-label="Proyek"
      style={{ width }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !document.fullscreenElement) close();
      }}
    >
      <div className="coding-project-toolbar">
        <strong>{project.stack.label}</strong>
        <button ref={closeButton} type="button" className="ghost small" onClick={close}>
          Tutup
        </button>
      </div>
      <div className="coding-project-toolbar" aria-label="Tampilan proyek">
        {project.previewSupported && (
          <button
            type="button"
            className="ghost small"
            aria-pressed={preview}
            onClick={() => {
              setError("");
              setTab("preview");
            }}
          >
            Preview
          </button>
        )}
        <button
          type="button"
          className="ghost small"
          aria-pressed={!preview && tab !== "changes"}
          onClick={() => {
            setError("");
            setTab("files");
          }}
        >
          File
        </button>
        <button
          className="ghost small"
          aria-pressed={tab === "changes"}
          onClick={() => setTab("changes")}
        >
          Perubahan
        </button>
        {preview && canBuild && (
          <button
            type="button"
            className="ghost small"
            disabled={sending || pending || buildState === "building"}
            onClick={refresh}
          >
            Muat ulang
          </button>
        )}
        {document.fullscreenEnabled && (
          <button
            type="button"
            className="ghost small"
            onClick={() => {
              const action = document.fullscreenElement
                ? document.exitFullscreen()
                : panel.current?.requestFullscreen();
              action?.catch(() => setError("Tampilan layar penuh gagal dibuka."));
            }}
          >
            Layar penuh
          </button>
        )}
        <button
          type="button"
          className="ghost small"
          disabled={downloading || !project.files.length}
          onClick={download}
        >
          Unduh ZIP
        </button>
      </div>
      <label className="coding-project-size">
        Lebar panel
        <input
          type="range"
          min={320}
          max={600}
          step={20}
          value={width}
          onChange={(event) => setWidth(event.currentTarget.valueAsNumber)}
        />
      </label>
      {error && (
        <p className="coding-project-notice" role="alert">
          {error}
        </p>
      )}
      {tab === "changes" ? (
        <ChangeList events={events} />
      ) : preview ? (
        <>
          {isolated && (
            <div className="coding-project-toolbar">
              <button
                className="ghost small"
                aria-pressed={!mobile}
                onClick={() => setMobile(false)}
              >
                Desktop
              </button>
              <button className="ghost small" aria-pressed={mobile} onClick={() => setMobile(true)}>
                Mobile
              </button>
              <a href={frameUrl.href} target="_blank" rel="noreferrer">
                Buka tab baru
              </a>
              <small>Daytona dapat meminta konfirmasi saat pertama dibuka.</small>
            </div>
          )}
          {isolated && (
            <iframe
              key={`${previewUrl}/${reload}`}
              style={mobile ? { maxWidth: 375, alignSelf: "center" } : undefined}
              title="Preview proyek"
              sandbox="allow-scripts allow-same-origin allow-forms"
              referrerPolicy="no-referrer"
              src={frameUrl.href}
            />
          )}
          {previewUrl && !isolated && (
            <p className="coding-project-notice" role="alert">
              URL preview tidak valid.
            </p>
          )}
          {(pending || buildState === "building") && (
            <p className="coding-project-notice" role="status">
              Menyiapkan preview…
            </p>
          )}
          {buildState === "failed" && !pending && (
            <p className="coding-project-notice" role="alert">
              {project.buildError || "Build gagal. Perbaiki source atau muat ulang preview."}
            </p>
          )}
          {!previewUrl && !pending && buildState === "idle" && (
            <p className="coding-project-notice" role="status">
              {sending
                ? "Agent sedang menyiapkan file proyek."
                : canBuild
                  ? "Preview sedang disiapkan."
                  : "Preview memerlukan index.html di folder utama."}
            </p>
          )}
        </>
      ) : (
        <>
          {!project.previewSupported && (
            <p className="coding-project-notice">
              {project.runtime
                ? "Runtime preview belum tersedia. Unduh ZIP dan buka README.md untuk menjalankan proyek."
                : "Jalankan proyek secara lokal dengan petunjuk di README.md."}
            </p>
          )}
          {project.files.length ? (
            <div className="coding-project-files">
              <nav className="coding-project-tree" aria-label="File proyek">
                <Tree nodes={tree} selected={displayPath} select={setSelected} />
              </nav>
              <section className="coding-project-source" aria-label="Source code">
                <p>{displayPath}</p>
                {content === undefined && !error ? (
                  <p role="status">Memuat file…</p>
                ) : highlighted !== null ? (
                  <pre tabIndex={0}>
                    <code>{highlighted}</code>
                  </pre>
                ) : (
                  <pre tabIndex={0}>
                    <code>{content}</code>
                  </pre>
                )}
              </section>
            </div>
          ) : (
            <p className="coding-project-notice" role="status">
              Belum ada file proyek.
            </p>
          )}
        </>
      )}
    </aside>
  );
}
