import { ChangeList, type LiveEvent } from "./CodingLive";
import { WebPreview } from "./chat/outputs";
import { Braces, ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown, Download, File, FileCode2, FileText, Image, Search } from "lucide-react";
import { CopyButton } from "./chat/primitives";
import { highlightCode } from "./chat/highlight";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { api } from "./api";
import { isMarkdownFile, MarkdownFilePreview, MarkdownModeSwitch, type MarkdownMode } from "./MarkdownFile";
import "./project-panel.css";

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

function fileIcon(path: string) {
  if (/\.(json|jsonc|yaml|yml)$/i.test(path)) return Braces;
  if (/\.(png|jpg|jpeg|svg|webp|gif)$/i.test(path)) return Image;
  if (/\.(md|txt|mdx)$/i.test(path)) return FileText;
  if (/\.(tsx?|jsx?|css|html|py|rs|go|php|vue|svelte)$/i.test(path)) return FileCode2;
  return File;
}

function Tree({
  files,
  selected,
  select,
}: {
  files: string[];
  selected: string;
  select: (path: string) => void;
}) {
  const treeRef = useRef<HTMLUListElement>(null);
  const [query, setQuery] = useState("");
  const filter = query.trim().toLowerCase();
  const nodes = useMemo(() => fileTree(files.filter(path => path.toLowerCase().includes(filter))), [files, filter]);
  const directories = useMemo(() => {
    const paths = new Set<string>();
    const visit = (branch: Map<string, FileNode>) => {
      for (const node of branch.values()) {
        if (node.children) {
          paths.add(node.path);
          visit(node.children);
        }
      }
    };
    visit(nodes);
    return paths;
  }, [nodes]);
  const [expanded, setExpanded] = useState(directories);
  useEffect(() => { setExpanded(directories); }, [filter]);
  const [focusedPath, setFocusedPath] = useState("");
  const visibleNodes = useMemo(() => {
    const map = new Map<string, FileNode>();
    const visit = (branch: Map<string, FileNode>) => {
      for (const node of branch.values()) {
        map.set(node.path, node);
        if (node.children) visit(node.children);
      }
    };
    visit(nodes);
    return map;
  }, [nodes]);
  const visiblePaths = useMemo(() => {
    const paths: string[] = [];
    const visit = (branch: Map<string, FileNode>) => {
      const sorted = [...branch.values()].sort(
        (a, b) =>
          Number(Boolean(b.children)) - Number(Boolean(a.children)) ||
          a.label.localeCompare(b.label),
      );
      for (const node of sorted) {
        paths.push(node.path);
        if (node.children && expanded.has(node.path)) visit(node.children);
      }
    };
    visit(nodes);
    return paths;
  }, [expanded, nodes]);
  const tabStop = (visiblePaths.includes(focusedPath) && focusedPath) || (visiblePaths.includes(selected) ? selected : visiblePaths[0] ?? "");

  useEffect(() => {
    if (!focusedPath || !treeRef.current?.contains(document.activeElement)) return;
    const item = [
      ...(treeRef.current?.querySelectorAll<HTMLButtonElement>('[role="treeitem"]') ?? []),
    ].find((candidate) => candidate.dataset.treePath === focusedPath);
    item?.focus();
  }, [focusedPath, visiblePaths]);

  function toggle(path: string) {
    setExpanded((current) => {
      const next = new Set(current);
      if (!next.delete(path)) next.add(path);
      return next;
    });
  }

  function onTreeKeyDown(event: ReactKeyboardEvent<HTMLUListElement>) {
    const target = event.target;
    if (!(target instanceof HTMLButtonElement) || target.dataset.treePath === undefined) return;
    const path = target.dataset.treePath;
    const node = visibleNodes.get(path);
    const index = visiblePaths.indexOf(path);
    const focus = (nextPath: string | undefined) => {
      if (!nextPath) return;
      event.preventDefault();
      setFocusedPath(nextPath);
    };

    if (event.key === "ArrowDown") focus(visiblePaths[index + 1]);
    else if (event.key === "ArrowUp") focus(visiblePaths[index - 1]);
    else if (event.key === "Home") focus(visiblePaths[0]);
    else if (event.key === "End") focus(visiblePaths.at(-1));
    else if (event.key === "ArrowRight" && node?.children) {
      event.preventDefault();
      if (!expanded.has(path)) toggle(path);
      else focus(visiblePaths[index + 1]);
    } else if (event.key === "ArrowLeft") {
      if (node?.children && expanded.has(path)) {
        event.preventDefault();
        toggle(path);
      } else {
        focus(path.slice(0, path.lastIndexOf("/")) || undefined);
      }
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (node?.children) toggle(path);
      else select(path);
    }
  }

  const render = (branch: Map<string, FileNode>, level: number): ReactNode => {
    const sorted = [...branch.values()].sort(
      (a, b) =>
        Number(Boolean(b.children)) - Number(Boolean(a.children)) || a.label.localeCompare(b.label),
    );
    return sorted.map((node, index) => {
      const isDirectory = Boolean(node.children);
      const open = expanded.has(node.path);
      const Icon = isDirectory ? (open ? ChevronDown : ChevronRight) : fileIcon(node.path);
      return (
        <li key={node.path} role="none">
          <button
            type="button"
            className={`kataku-project-tree-item${selected === node.path ? " is-selected" : ""}${isDirectory ? " is-directory" : " is-file"}`}
            role="treeitem"
            aria-level={level}
            aria-posinset={index + 1}
            aria-setsize={sorted.length}
            aria-expanded={isDirectory ? open : undefined}
            aria-selected={!isDirectory && selected === node.path}
            tabIndex={tabStop === node.path ? 0 : -1}
            data-tree-path={node.path}
            onFocus={() => setFocusedPath(node.path)}
            onClick={() => {
              setFocusedPath(node.path);
              if (isDirectory) toggle(node.path);
              else select(node.path);
            }}
          >
            <Icon size={15} aria-hidden="true" />
            <span title={node.path} className="kataku-project-tree-label">{node.label}</span>
          </button>
          {isDirectory && open && (
            <ul role="group">{render(node.children!, level + 1)}</ul>
          )}
        </li>
      );
    });
  };

  const allOpen = [...directories].every(path => expanded.has(path));
  const Toggle = allOpen ? ChevronsDownUp : ChevronsUpDown;
  const label = allOpen ? "Tutup semua folder" : "Buka semua folder";
  return (
    <>
      <div className="project-search">
        <label><Search size={14} aria-hidden="true" />
          <input type="search" aria-label="Cari file" placeholder="Cari file" value={query}
            onChange={event => { setFocusedPath(""); setQuery(event.target.value); }} />
        </label>
        <button type="button" className="icon-button" title={label} aria-label={label}
          disabled={!directories.size} onClick={() => { setFocusedPath(""); setExpanded(allOpen ? new Set() : directories); }}>
          <Toggle size={15} />
        </button>
      </div>
      {!nodes.size && <p className="kataku-project-notice" role="status">File tidak ditemukan.</p>}
      <ul
        ref={treeRef}
        className="kataku-project-tree-root"
        role="tree"
        aria-label="Struktur file proyek"
        aria-describedby="kataku-project-tree-help"
        onKeyDown={onTreeKeyDown}
      >
        {render(nodes, 1)}
      </ul>
    </>
  );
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
  const [selected, setSelected] = useState("");
  const [markdownMode, setMarkdownMode] = useState<MarkdownMode>("preview");
  const [source, setSource] = useState<{ path: string; content: string; revision: number } | null>(
    null,
  );
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const [fileAttempt, setFileAttempt] = useState(0);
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
  const buildState = project.buildStatus;
  const buildLabel = {
    idle: "Belum dibangun",
    building: "Sedang dibangun",
    ready: "Siap",
    failed: "Gagal",
  }[buildState];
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
  }, [base, displayPath, fileAttempt, preview, project.revision, tab]);

  const content =
    source?.path === displayPath && source.revision === project.revision
      ? source.content
      : undefined;
  const highlighted = useMemo(() => content === undefined ? null
    : highlightCode(content, displayPath.split(".").pop()?.toLowerCase() ?? ""), [content, displayPath]);
  const numbers = useMemo(() => content?.split("\n").map((_, i) => i + 1).join("\n"), [content]);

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
      className="coding-project-panel kataku-project-panel"
      ref={panel}
      aria-label="Proyek"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !document.fullscreenElement) close();
      }}
    >
      <header className="kataku-project-header">
        <div className="kataku-project-identity">
          <div>
            <p className="kataku-project-kicker">Ruang proyek</p>
            <h2>{project.stack.label}</h2>
          </div>
          <span className={`kataku-project-build is-${buildState}`}>
            <span className="kataku-project-build-dot" aria-hidden="true" />
            {buildLabel}
          </span>
        </div>
        <button ref={closeButton} type="button" className="ghost small kataku-project-close" onClick={close}>
          Tutup
        </button>
      </header>
      <nav className="kataku-project-tabs" aria-label="Tampilan proyek">
        {project.previewSupported && (
          <button
            type="button"
            className="kataku-project-tab"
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
          className="kataku-project-tab"
          aria-pressed={!preview && tab !== "changes"}
          onClick={() => {
            setError("");
            setTab("files");
          }}
        >
          File
        </button>
        <button
          type="button"
          className="kataku-project-tab"
          aria-pressed={tab === "changes"}
          onClick={() => {
            setError("");
            setTab("changes");
          }}
        >
          Perubahan
        </button>
      </nav>
      <div className="kataku-project-actions" aria-label="Aksi proyek">
        {preview && canBuild && !isolated && (
          <button
            type="button"
            className="ghost small kataku-project-action"
            disabled={sending || pending || buildState === "building"}
            onClick={refresh}
          >
            Muat ulang
          </button>
        )}
        {document.fullscreenEnabled && (
          <button
            type="button"
            className="ghost small kataku-project-action"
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
          className="ghost small kataku-project-action"
          disabled={downloading || !project.files.length}
          onClick={download}
        >
          {downloading ? "Mengunduh…" : "Unduh ZIP"}
        </button>
      </div>
      {error && (
        <p className="coding-project-notice kataku-project-notice is-error" role="alert">
          {error}
        </p>
      )}
      <div className="kataku-project-body">
        {tab === "changes" ? (
          <div className="kataku-project-changes">
            <ChangeList events={events} />
          </div>
        ) : preview ? (
          <div className="kataku-project-preview">
            {isolated && (
              <>
                <WebPreview
                  url={frameUrl.href}
                  frameKey={`${previewUrl}/${reload}`}
                  onReload={canBuild ? refresh : undefined}
                  reloading={sending || pending || buildState === "building"}
                />
                <p className="coding-project-notice kataku-project-notice">
                  Daytona dapat meminta konfirmasi saat pertama dibuka.
                </p>
              </>
            )}
            {previewUrl && !isolated && (
              <p className="coding-project-notice kataku-project-notice is-error" role="alert">
                URL preview tidak valid.
              </p>
            )}
            {(pending || buildState === "building") && (
              <p className="coding-project-notice kataku-project-notice" role="status">
                Menyiapkan preview…
              </p>
            )}
            {buildState === "failed" && !pending && (
              <p className="coding-project-notice kataku-project-notice is-error" role="alert">
                {project.buildError || "Build gagal. Perbaiki source atau muat ulang preview."}
              </p>
            )}
            {!previewUrl && !pending && buildState === "idle" && (
              <p className="coding-project-notice kataku-project-notice" role="status">
                {sending
                  ? "Agent sedang menyiapkan file proyek."
                  : canBuild
                    ? "Preview sedang disiapkan."
                    : "Preview memerlukan index.html di folder utama."}
              </p>
            )}
          </div>
        ) : (
          <div className="kataku-project-file-view">
            {!project.previewSupported && (
              <p className="coding-project-notice kataku-project-notice">
                {project.runtime
                  ? "Runtime preview belum tersedia. Unduh ZIP dan buka README.md untuk menjalankan proyek."
                  : "Jalankan proyek secara lokal dengan petunjuk di README.md."}
              </p>
            )}
            {project.files.length ? (
              <div className="coding-project-files kataku-project-files">
                <nav className="coding-project-tree kataku-project-tree" aria-label="File proyek">
                  <p id="kataku-project-tree-help" className="visually-hidden">
                    Gunakan tombol panah untuk berpindah. Panah kanan dan kiri membuka atau menutup folder.
                    Enter memilih file.
                  </p>
                  <Tree files={project.files} selected={displayPath} select={setSelected} />
                </nav>
                <section className="coding-project-source kataku-project-source" aria-label="Kode sumber">
                  <div className="kataku-project-source-head">
                    <p title={displayPath}>{displayPath}</p>
                    {content !== undefined && <>
                      <CopyButton text={content} label="Salin kode" />
                      <button type="button" className="icon-button" title="Unduh file" aria-label="Unduh file" onClick={() => {
                        const link = document.createElement("a");
                        link.href = URL.createObjectURL(new Blob([content], { type: "text/plain" }));
                        link.download = displayPath.split("/").pop()!;
                        link.click();
                        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
                      }}><Download size={15} /></button>
                    </>}
                  </div>
                  {isMarkdownFile(displayPath) && <MarkdownModeSwitch mode={markdownMode} onChange={setMarkdownMode} />}
                  <div className="kataku-project-source-content">
                    {content === undefined && !error ? (
                      <p className="kataku-project-loading" role="status">Memuat file…</p>
                    ) : error ? (
                      <div className="kataku-project-loading" role="alert">
                        <span>Isi file tidak tersedia.</span>
                        <button
                          type="button"
                          className="ghost small"
                          onClick={() => setFileAttempt((attempt) => attempt + 1)}
                        >
                          Coba lagi
                        </button>
                      </div>
                    ) : isMarkdownFile(displayPath) && markdownMode === "preview" ? (
                      <MarkdownFilePreview content={content ?? ""} />
                    ) : (
                      <pre tabIndex={0} aria-label={`Isi file ${displayPath}, baca saja`}>
                        <span className="project-lines" aria-hidden="true">{numbers}</span>
                        <code>{highlighted}</code>
                      </pre>
                    )}
                  </div>
                </section>
              </div>
            ) : (
              <p className="coding-project-notice kataku-project-notice" role="status">
                Belum ada file proyek.
              </p>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
