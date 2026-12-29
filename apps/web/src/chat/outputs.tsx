/** Results of the agent's work: artifacts, changed files, commits, the run canvas and previews. */
import {
  ChevronDown,
  ChevronRight,
  Code,
  Download,
  ExternalLink,
  Eye,
  FileText,
  Folder,
  FolderOpen,
  GitCommitHorizontal,
  Maximize,
  Minus,
  Monitor,
  Plus,
  RotateCw,
  Smartphone,
} from "lucide-react";
import type { CommitFile, CommitInfo } from "@kataku/shared-types";
import { type KeyboardEvent, type PointerEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { api } from "../api";
import type { Artifact as ArtifactData } from "../ChatArtifacts";
import type { Change } from "../CodingLive";
import { Card, CodeBlock, CopyButton, cx, formatBytes, statusText, Trace } from "./primitives";
import { buildTree, type Graph, NODE_HEIGHT, NODE_WIDTH, type TreeEntry } from "./run-view";

export function Artifact({
  artifact,
  orgId,
  onOpen,
  loadContent,
}: {
  artifact: ArtifactData;
  orgId: string;
  onOpen: (artifact: ArtifactData) => void;
  /** Overrides the request, for the component gallery. */
  loadContent?: () => Promise<string>;
}) {
  const [preview, setPreview] = useState(false);
  const [content, setContent] = useState<string>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const load = loadContent ?? (async () => {
    const data = await api<{ artifact: { content: string } }>(`/api/artifacts/revisions/${artifact.revisionId}`, {
      headers: { "X-Organization-Id": orgId },
    });
    return data.artifact.content;
  });
  const read = async () => {
    const value = content ?? (await load());
    setContent(value);
    return value;
  };
  async function togglePreview() {
    if (preview) return setPreview(false);
    setPreview(true);
    setError("");
    try {
      await read();
    } catch (failure) {
      setError((failure as Error).message);
    }
  }
  async function download() {
    setBusy(true);
    setError("");
    try {
      const url = URL.createObjectURL(new Blob([await read()], { type: "text/plain;charset=utf-8" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = artifact.name.split("/").at(-1) ?? "artifact.txt";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const Icon = artifact.kind === "document" ? FileText : Code;
  return (
    <Card
      className="ai-artifact"
      label={`Artifact ${artifact.name}`}
      icon={<Icon size={16} />}
      title={
        <button type="button" className="ai-artifact-open" onClick={() => onOpen(artifact)}>
          {artifact.name}
        </button>
      }
      description={`${artifact.kind === "document" ? "Dokumen" : "Kode"} · Versi ${artifact.version} · ${formatBytes(artifact.bytes)}`}
      actions={
        <>
          <button
            type="button"
            className="ai-icon-button"
            aria-label={`${preview ? "Tutup" : "Lihat"} pratinjau ${artifact.name}`}
            aria-expanded={preview}
            title="Pratinjau"
            onClick={togglePreview}
          >
            <Eye size={14} aria-hidden="true" />
          </button>
          <CopyButton text={read} label={`Salin isi ${artifact.name}`} />
          <button
            type="button"
            className="ai-icon-button"
            aria-label={`Unduh ${artifact.name}`}
            title="Unduh"
            disabled={busy}
            onClick={download}
          >
            <Download size={14} aria-hidden="true" />
          </button>
        </>
      }
    >
      {(preview || error) && (
        <>
          {error && <p className="ai-error-text" role="alert">{error}</p>}
          {preview && !error && (content === undefined
            ? <p role="status">Memuat isi…</p>
            : content ? <CodeBlock code={content} copy={false} /> : <p>File ini kosong.</p>)}
        </>
      )}
    </Card>
  );
}

const actionText: Record<string, string> = { create: "baru", delete: "dihapus" };

function Patch({ change }: { change: Change }) {
  return (
    <pre className="ai-patch" tabIndex={0} aria-label={`Perubahan ${change.path}`}>
      {change.patch
        ? change.patch.split("\n").map((line, index) => (
            <span key={index} className={line.startsWith("+") ? "is-added" : line.startsWith("-") ? "is-removed" : ""}>
              {line}
              {"\n"}
            </span>
          ))
        : "Tidak ada baris yang berubah."}
    </pre>
  );
}

export function FileTree({ changes, defaultSelected }: { changes: Change[]; defaultSelected?: string }) {
  const [selected, setSelected] = useState(defaultSelected ?? "");
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const byPath = new Map(changes.map((change) => [change.path, change]));
  const added = changes.reduce((sum, change) => sum + change.added, 0);
  const removed = changes.reduce((sum, change) => sum + change.removed, 0);
  const current = byPath.get(selected);
  const toggle = (path: string) =>
    setClosed((previous) => {
      const next = new Set(previous);
      if (!next.delete(path)) next.add(path);
      return next;
    });
  const render = (entries: TreeEntry[]): ReactNode => (
    <ul>
      {entries.map((entry) => {
        if (entry.children) {
          const open = !closed.has(entry.path);
          return (
            <li key={`dir:${entry.path}`}>
              <button type="button" className="ai-file" aria-expanded={open} onClick={() => toggle(entry.path)}>
                {open ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
                {open ? <FolderOpen size={14} aria-hidden="true" /> : <Folder size={14} aria-hidden="true" />}
                <span>{entry.name}</span>
              </button>
              {open && render(entry.children)}
            </li>
          );
        }
        const change = byPath.get(entry.path)!;
        return (
          <li key={entry.path}>
            <button
              type="button"
              className="ai-file"
              aria-pressed={selected === entry.path}
              onClick={() => setSelected(selected === entry.path ? "" : entry.path)}
            >
              <FileText size={14} aria-hidden="true" />
              <span>{entry.name}</span>
              {actionText[change.action] && <small>{actionText[change.action]}</small>}
              <span className="ai-diffstat">
                <b>+{change.added}</b> <em>−{change.removed}</em>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
  return (
    <Card
      className="ai-file-tree"
      label="File yang diubah"
      icon={<FolderOpen size={16} />}
      title={`${changes.length} file diubah`}
      description={<span className="ai-diffstat"><b>+{added}</b> <em>−{removed}</em> baris</span>}
    >
      {render(buildTree(changes.map((change) => change.path)))}
      {current && <Patch change={current} />}
    </Card>
  );
}

const commitStatus: Record<CommitFile["status"], [string, string]> = {
  added: ["A", "ditambahkan"],
  modified: ["M", "diubah"],
  deleted: ["D", "dihapus"],
  renamed: ["R", "diganti nama"],
};

export function Commit({ commit }: { commit: CommitInfo }) {
  const [title = "", ...rest] = commit.message.split("\n");
  const date = new Date(commit.date);
  return (
    <Card
      className="ai-commit"
      label={`Commit ${commit.shortHash}`}
      icon={<GitCommitHorizontal size={16} />}
      title={title}
      description={
        <>
          <code>{commit.shortHash}</code> · {commit.author}
          {!Number.isNaN(date.getTime()) && (
            <> · <time dateTime={commit.date}>{date.toLocaleString("id-ID", { dateStyle: "medium", timeStyle: "short" })}</time></>
          )}
        </>
      }
      actions={<CopyButton text={commit.hash} label="Salin hash commit" />}
    >
      {rest.join("\n").trim() && <p className="ai-commit-body">{rest.join("\n").trim()}</p>}
      {commit.files.length > 0 && (
        <Trace title={`${commit.files.length} file dalam commit ini`}>
          <ul className="ai-commit-files">
            {commit.files.map((file) => (
              <li key={file.path}>
                <span className={`ai-file-status is-${file.status}`} aria-hidden="true">{commitStatus[file.status][0]}</span>
                <span className="visually-hidden">{commitStatus[file.status][1]}: </span>
                <code>{file.path}</code>
                {file.added !== undefined && file.removed !== undefined && (
                  <span className="ai-diffstat"><b>+{file.added}</b> <em>−{file.removed}</em></span>
                )}
              </li>
            ))}
          </ul>
        </Trace>
      )}
    </Card>
  );
}

type View = { x: number; y: number; scale: number };
const clampScale = (scale: number) => Math.min(2, Math.max(0.4, scale));
const short = (text: string, length: number) => (text.length > length ? `${text.slice(0, length - 1)}…` : text);

/** Read-only, pannable and zoomable graph of one run. */
export function Canvas({ graph }: { graph: Graph }) {
  const viewport = useRef<HTMLDivElement>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const [view, setView] = useState<View>({ x: 16, y: 16, scale: 1 });

  function fit() {
    const width = viewport.current?.clientWidth ?? 0;
    const height = viewport.current?.clientHeight ?? 0;
    // Never shrink past a readable size; a long run starts at its top and can be panned.
    const scale = Math.max(0.6, Math.min(1, (width - 32) / graph.width, (height - 32) / graph.height));
    setView({ x: Math.max(16, (width - graph.width * scale) / 2), y: 16, scale });
  }
  useEffect(fit, [graph.width]);

  function zoom(factor: number, at?: { x: number; y: number }) {
    setView((current) => {
      const center = at ?? {
        x: (viewport.current?.clientWidth ?? 0) / 2,
        y: (viewport.current?.clientHeight ?? 0) / 2,
      };
      const scale = clampScale(current.scale * factor);
      const ratio = scale / current.scale;
      return { scale, x: center.x - (center.x - current.x) * ratio, y: center.y - (center.y - current.y) * ratio };
    });
  }
  const local = (event: { clientX: number; clientY: number }) => {
    const box = viewport.current!.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  };

  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    // Plain wheel keeps scrolling the chat; only a zoom gesture is taken over.
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      zoom(event.deltaY < 0 ? 1.1 : 0.9, local(event));
    };
    element.addEventListener("wheel", wheel, { passive: false });
    return () => element.removeEventListener("wheel", wheel);
  }, []);

  function move(event: PointerEvent<HTMLDivElement>) {
    const previous = pointers.current.get(event.pointerId);
    if (!previous) return;
    const next = { x: event.clientX, y: event.clientY };
    const others = [...pointers.current].filter(([id]) => id !== event.pointerId).map(([, point]) => point);
    pointers.current.set(event.pointerId, next);
    if (others[0]) {
      const before = Math.hypot(previous.x - others[0].x, previous.y - others[0].y);
      const after = Math.hypot(next.x - others[0].x, next.y - others[0].y);
      if (before > 0) zoom(after / before, local({ clientX: (next.x + others[0].x) / 2, clientY: (next.y + others[0].y) / 2 }));
    } else {
      setView((current) => ({ ...current, x: current.x + next.x - previous.x, y: current.y + next.y - previous.y }));
    }
  }

  function key(event: KeyboardEvent<HTMLDivElement>) {
    const pan: Record<string, [number, number]> = {
      ArrowLeft: [48, 0], ArrowRight: [-48, 0], ArrowUp: [0, 48], ArrowDown: [0, -48],
    };
    if (pan[event.key]) {
      const [dx, dy] = pan[event.key]!;
      setView((current) => ({ ...current, x: current.x + dx, y: current.y + dy }));
    } else if (event.key === "+" || event.key === "=") zoom(1.2);
    else if (event.key === "-") zoom(1 / 1.2);
    else if (event.key === "0") fit();
    else return;
    event.preventDefault();
    event.stopPropagation();
  }

  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  return (
    <div className="ai-canvas">
      <div
        ref={viewport}
        className="ai-canvas-viewport"
        tabIndex={0}
        role="group"
        aria-label="Canvas run. Tombol panah menggeser, plus dan minus mengatur zoom, 0 mengembalikan tampilan."
        onKeyDown={key}
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
        }}
        onPointerMove={move}
        onPointerUp={(event) => pointers.current.delete(event.pointerId)}
        onPointerCancel={(event) => pointers.current.delete(event.pointerId)}
      >
        <svg width="100%" height="100%" aria-hidden="true">
          <g transform={`translate(${view.x} ${view.y}) scale(${view.scale})`}>
            {graph.edges.map(([from, to]) => {
              const a = byId.get(from)!;
              const b = byId.get(to)!;
              const path = a.x === b.x
                ? `M ${a.x + NODE_WIDTH / 2} ${a.y + NODE_HEIGHT} V ${b.y}`
                : `M ${a.x + NODE_WIDTH} ${a.y + NODE_HEIGHT / 2} C ${a.x + NODE_WIDTH + 32} ${a.y + NODE_HEIGHT / 2}, ${b.x - 32} ${b.y + NODE_HEIGHT / 2}, ${b.x} ${b.y + NODE_HEIGHT / 2}`;
              return <path key={`${from}-${to}`} d={path} className="ai-edge" />;
            })}
            {graph.nodes.map((node) => (
              <g key={node.id} transform={`translate(${node.x} ${node.y})`} className={`ai-node is-${node.status}`}>
                <title>{`${node.label}, ${statusText[node.status]}${node.sub ? `, ${node.sub}` : ""}`}</title>
                <rect width={NODE_WIDTH} height={NODE_HEIGHT} rx="10" />
                <text x="12" y="23" className="ai-node-label">{short(node.label, 27)}</text>
                <text x="12" y="42" className="ai-node-sub">
                  {short([statusText[node.status], node.sub].filter(Boolean).join(" · "), 32)}
                </text>
              </g>
            ))}
          </g>
        </svg>
      </div>
      <ol className="visually-hidden">
        {graph.nodes.map((node) => (
          <li key={node.id}>{[node.label, node.sub, statusText[node.status]].filter(Boolean).join(", ")}</li>
        ))}
      </ol>
      <div className="ai-canvas-controls">
        <button type="button" className="ai-icon-button" aria-label="Perkecil" onClick={() => zoom(1 / 1.2)}>
          <Minus size={14} aria-hidden="true" />
        </button>
        <span aria-live="polite">{Math.round(view.scale * 100)}%</span>
        <button type="button" className="ai-icon-button" aria-label="Perbesar" onClick={() => zoom(1.2)}>
          <Plus size={14} aria-hidden="true" />
        </button>
        <button type="button" className="ai-icon-button" aria-label="Pas ke layar" onClick={fit}>
          <Maximize size={14} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

/** Frame around a cross-origin preview: only controls that work from outside the frame. */
export function WebPreview({
  url,
  frameKey,
  onReload,
  reloading = false,
  children,
}: {
  url: string;
  frameKey?: string;
  onReload?: () => void;
  reloading?: boolean;
  children?: ReactNode;
}) {
  const [mobile, setMobile] = useState(false);
  const address = new URL(url);
  return (
    <div className={cx("ai-web-preview", mobile && "is-mobile")}>
      <div className="ai-web-bar">
        {onReload && (
          <button type="button" className="ai-icon-button" aria-label="Muat ulang preview" title="Muat ulang" disabled={reloading} onClick={onReload}>
            <RotateCw size={14} aria-hidden="true" />
          </button>
        )}
        <input readOnly value={address.host + address.pathname} aria-label="Alamat preview" />
        <button type="button" className="ai-icon-button" aria-label="Tampilan desktop" aria-pressed={!mobile} title="Desktop" onClick={() => setMobile(false)}>
          <Monitor size={14} aria-hidden="true" />
        </button>
        <button type="button" className="ai-icon-button" aria-label="Tampilan ponsel" aria-pressed={mobile} title="Ponsel" onClick={() => setMobile(true)}>
          <Smartphone size={14} aria-hidden="true" />
        </button>
        <a className="ai-icon-button" href={url} target="_blank" rel="noreferrer" aria-label="Buka preview di tab baru" title="Buka tab baru">
          <ExternalLink size={14} aria-hidden="true" />
        </a>
      </div>
      {children ?? (
        <iframe
          key={frameKey}
          title="Preview proyek"
          sandbox="allow-scripts allow-same-origin allow-forms"
          referrerPolicy="no-referrer"
          src={url}
        />
      )}
    </div>
  );
}
