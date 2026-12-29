import { Code2, Download, FileDiff, Maximize2, Monitor, RotateCw, X } from "lucide-react";
import { ChangeList, type LiveEvent } from "./CodingLive";
import { WebPreview } from "./chat/outputs";
import { common, createLowlight } from "lowlight";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { api } from "./api";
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

function Tree({
  nodes,
  selected,
  select,
  search,
}: {
  nodes: Map<string, FileNode>;
  selected: string;
  select: (path: string) => void;
  search: string;
}) {
  const treeRef = useRef<HTMLUListElement>(null);
  const [expanded, setExpanded] = useState<Set<string>>(() => {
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
  });
  const [focusedPath, setFocusedPath] = useState("");
  const normalizedSearch = search.trim().toLocaleLowerCase();
  const filteredNodes = useMemo(() => {
    if (!normalizedSearch) return nodes;
    const filter = (branch: Map<string, FileNode>): Map<string, FileNode> => {
      const result = new Map<string, FileNode>();
      for (const node of branch.values()) {
        if (!node.children) {
          if (`${node.path} ${node.label}`.toLocaleLowerCase().includes(normalizedSearch)) {
            result.set(node.label, node);
          }
          continue;
        }
        const children = filter(node.children);
        if (children.size) {
          result.set(node.label, { ...node, children });
        } else if (`${node.path} ${node.label}`.toLocaleLowerCase().includes(normalizedSearch)) {
          result.set(node.label, node);
        }
      }
      return result;
    };
    return filter(nodes);
  }, [nodes, normalizedSearch]);
  const searchExpanded = useMemo(() => {
    const paths = new Set<string>();
    const visit = (branch: Map<string, FileNode>) => {
      for (const node of branch.values()) {
        if (node.children) {
          paths.add(node.path);
          visit(node.children);
        }
      }
    };
    if (normalizedSearch) visit(filteredNodes);
    return paths;
  }, [filteredNodes, normalizedSearch]);
  useEffect(() => {
    if (!normalizedSearch) return;
    setExpanded((current) => new Set([...current, ...searchExpanded]));
  }, [normalizedSearch, searchExpanded]);
  const openPaths = expanded;
  const visibleNodes = useMemo(() => {
    const map = new Map<string, FileNode>();
    const visit = (branch: Map<string, FileNode>) => {
      for (const node of branch.values()) {
        map.set(node.path, node);
        if (node.children) visit(node.children);
      }
    };
    visit(filteredNodes);
    return map;
  }, [filteredNodes]);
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
        if (node.children && openPaths.has(node.path)) visit(node.children);
      }
    };
    visit(filteredNodes);
    return paths;
  }, [filteredNodes, openPaths]);
  const tabStop = visiblePaths.includes(focusedPath)
    ? focusedPath
    : visiblePaths.includes(selected)
      ? selected
      : visiblePaths[0] ?? "";

  useEffect(() => {
    if (!focusedPath) return;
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
      if (!openPaths.has(path)) toggle(path);
      else focus(visiblePaths[index + 1]);
    } else if (event.key === "ArrowLeft") {
      if (node?.children && openPaths.has(path)) {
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
      const open = openPaths.has(node.path);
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
            <span className="kataku-project-tree-caret" aria-hidden="true">
              {isDirectory ? (open ? "⌄" : "›") : ""}
            </span>
            <span className={`kataku-project-tree-mark${isDirectory ? " is-folder" : " is-file"}`} aria-hidden="true" />
            <span className="kataku-project-tree-label" title={node.label}>{node.label}</span>
          </button>
          {isDirectory && open && (
            <ul role="group">{render(node.children!, level + 1)}</ul>
          )}
        </li>
      );
    });
  };

  return (
    <ul
      ref={treeRef}
      className="kataku-project-tree-root"
      role="tree"
      aria-label="Struktur file proyek"
      aria-describedby="kataku-project-tree-help"
      onKeyDown={onTreeKeyDown}
    >
      {render(filteredNodes, 1)}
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
  const [selected, setSelected] = useState("");
  const [fileSearch, setFileSearch] = useState("");
  const [source, setSource] = useState<{ path: string; content: string; revision: number } | null>(
    null,
  );
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const [fileAttempt, setFileAttempt] = useState(0);
  const [pending, setPending] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [fallbackFullscreen, setFallbackFullscreen] = useState(false);
  const [browserFullscreen, setBrowserFullscreen] = useState(false);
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
  const fullscreen = fallbackFullscreen || browserFullscreen;

  useEffect(() => {
    closeButton.current?.focus();
  }, []);

  useEffect(() => {
    const update = () => setBrowserFullscreen(document.fullscreenElement === panel.current);
    document.addEventListener("fullscreenchange", update);
    return () => document.removeEventListener("fullscreenchange", update);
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

  async function toggleFullscreen() {
    setError("");
    if (fallbackFullscreen) {
      setFallbackFullscreen(false);
      return;
    }
    if (document.fullscreenElement === panel.current) {
      try {
        await document.exitFullscreen();
      } catch {
        setFallbackFullscreen(true);
      }
      return;
    }
    try {
      if (!document.fullscreenEnabled || !panel.current?.requestFullscreen) {
        setFallbackFullscreen(true);
        return;
      }
      await panel.current.requestFullscreen();
    } catch {
      setFallbackFullscreen(true);
    }
  }

  return (
    <aside
      id="coding-project-panel"
      className={`coding-project-panel kataku-project-panel${fallbackFullscreen ? " is-fallback-fullscreen" : ""}`}
      ref={panel}
      aria-label="Proyek"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        if (fallbackFullscreen) {
          event.preventDefault();
          setFallbackFullscreen(false);
        } else if (!document.fullscreenElement) {
          close();
        }
      }}
    >
      <header className="kataku-project-header">
        <nav className="kataku-project-tabs" aria-label="Tampilan proyek">
          {(
            [
              ["preview", "Preview", Monitor],
              ["files", "File", Code2],
              ["changes", "Perubahan", FileDiff],
            ] as const
          )
            .filter(([id]) => id !== "preview" || project.previewSupported)
            .map(([id, label, Icon]) => {
              const active = id === "preview" ? preview : id === "changes" ? tab === id : !preview && tab !== "changes";
              return (
                <button
                  key={id}
                  type="button"
                  className="kataku-project-tab"
                  aria-pressed={active}
                  title={label}
                  onClick={() => {
                    setError("");
                    setTab(id);
                  }}
                >
                  <Icon size={16} aria-hidden="true" />
                  <span>{label}</span>
                </button>
              );
            })}
        </nav>
        <div className="kataku-project-identity">
          <h2>{project.stack.label}</h2>
          <span className={`kataku-project-build is-${buildState}`} title={buildLabel}>
            <span className="kataku-project-build-dot" aria-hidden="true" />
            <span className="visually-hidden">{buildLabel}</span>
          </span>
        </div>
        <div className="kataku-project-actions" role="group" aria-label="Aksi proyek">
          {preview && canBuild && !isolated && (
            <button
              type="button"
              className="kataku-project-action"
              title="Muat ulang"
              disabled={sending || pending || buildState === "building"}
              onClick={refresh}
            >
              <RotateCw size={16} aria-hidden="true" />
              <span className="visually-hidden">Muat ulang</span>
            </button>
          )}
          <button
            type="button"
            className="kataku-project-action"
            title={fullscreen ? "Keluar dari layar penuh" : "Layar penuh"}
            aria-label={fullscreen ? "Keluar dari layar penuh" : "Layar penuh"}
            aria-pressed={fullscreen}
            onClick={() => void toggleFullscreen()}
          >
            <Maximize2 size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="kataku-project-action"
            title={downloading ? "Mengunduh…" : "Unduh ZIP"}
            disabled={downloading || !project.files.length}
            onClick={download}
          >
            <Download size={16} aria-hidden="true" />
            <span className="visually-hidden">{downloading ? "Mengunduh…" : "Unduh ZIP"}</span>
          </button>
          <button
            ref={closeButton}
            type="button"
            className="kataku-project-action"
            title="Tutup panel proyek"
            onClick={close}
          >
            <X size={16} aria-hidden="true" />
            <span className="visually-hidden">Tutup panel proyek</span>
          </button>
        </div>
      </header>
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
              <p className={`coding-project-notice kataku-project-notice${isolated ? "" : " is-empty"}`} role="status">
                Menyiapkan preview…
              </p>
            )}
            {buildState === "failed" && !pending && (
              <p className="coding-project-notice kataku-project-notice is-error" role="alert">
                {project.buildError || "Build gagal. Perbaiki source atau muat ulang preview."}
              </p>
            )}
            {!previewUrl && !pending && buildState === "idle" && (
              <p className="coding-project-notice kataku-project-notice is-empty" role="status">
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
                  <div className="kataku-project-section-label">File proyek</div>
                  <label className="kataku-project-search">
                    <span className="visually-hidden">Cari file proyek</span>
                    <input
                      type="search"
                      value={fileSearch}
                      onChange={(event) => setFileSearch(event.currentTarget.value)}
                      placeholder="Cari file"
                    />
                  </label>
                  <p id="kataku-project-tree-help" className="visually-hidden">
                    Gunakan tombol panah untuk berpindah. Panah kanan dan kiri membuka atau menutup folder.
                    Enter memilih file.
                  </p>
                  {fileSearch.trim() && ![...project.files].some((path) =>
                    path.toLocaleLowerCase().includes(fileSearch.trim().toLocaleLowerCase()),
                  ) ? (
                    <p className="kataku-project-search-empty" role="status">Tidak ada file yang cocok.</p>
                  ) : (
                    <Tree nodes={tree} selected={displayPath} select={setSelected} search={fileSearch} />
                  )}
                </nav>
                <section className="coding-project-source kataku-project-source" aria-label="Kode sumber">
                  <div className="kataku-project-source-head">
                    <p>{displayPath}</p>
                    <span>Baca saja</span>
                  </div>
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
                    ) : (
                      <div className="kataku-project-code">
                        <pre className="kataku-project-lines" aria-hidden="true">
                          {content!.replace(/\n$/, "").split("\n").map((_, index) => index + 1).join("\n")}
                        </pre>
                        <pre tabIndex={0} aria-label={`Isi file ${displayPath}, baca saja`}>
                          <code>{highlighted ?? content}</code>
                        </pre>
                      </div>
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
