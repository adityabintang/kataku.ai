import { Code, Download, FileText, Search, Upload, X } from "lucide-react";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { api } from "./api";

export type ChatMode = "plan" | "agent";
export type ReasoningEffort = "auto" | "none" | "low" | "medium" | "high" | "max";
type ArtifactKind = "document" | "code";
export type Artifact = {
  artifactId: string;
  revisionId: string;
  name: string;
  kind: ArtifactKind;
  version: number;
  bytes: number;
};

export const artifactExtensions = ["txt", "md", "csv", "tsv", "json", "log", "yaml", "yml", "xml"];
export const artifactFileLimit = 200 * 1024;
export const artifactContextLimit = 400 * 1024;
export const reasoningLabels: Record<ReasoningEffort, string> = {
  auto: "Otomatis", none: "Mati", low: "Rendah", medium: "Sedang", high: "Tinggi", max: "Maksimum",
};

export async function uploadArtifact(file: File, orgId: string, name = file.name) {
  const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
  if (!artifactExtensions.includes(extension)) throw new Error(`Format ${file.name} belum didukung.`);
  if (file.size > artifactFileLimit) throw new Error(`${file.name} melebihi 200 KB.`);
  let content: string;
  try {
    content = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
  } catch {
    throw new Error(`${file.name} tidak bisa dibaca sebagai teks UTF-8.`);
  }
  const result = await api<{ artifact: Artifact }>("/api/artifacts", {
    method: "POST",
    headers: { "X-Organization-Id": orgId },
    body: JSON.stringify({ name, content }),
  });
  return result.artifact;
}

export function ArtifactCards({ artifacts, open }: { artifacts: Artifact[]; open: (artifact: Artifact) => void }) {
  return (
    <ul className="artifact-cards" aria-label="Artifact keluaran">
      {artifacts.map((artifact) => (
        <li key={artifact.revisionId}>
          <button type="button" className="artifact-row" onClick={() => open(artifact)}>
            <ArtifactIcon kind={artifact.kind} />
            <span className="artifact-details">
              <strong>{artifact.name}</strong>
              <span>{artifact.kind === "document" ? "Dokumen" : "Kode"} · Versi {artifact.version}</span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function ArtifactIcon({ kind }: { kind: ArtifactKind }) {
  const Icon = kind === "document" ? FileText : Code;
  return <Icon size={17} aria-hidden="true" />;
}

type ArtifactDialogProps = {
  orgId: string;
  selected: Artifact[];
  revision?: Artifact;
  onClose: () => void;
  onPick: (artifacts: Artifact[]) => void;
};

export function ArtifactDialog({ orgId, selected, revision, onClose, onPick }: ArtifactDialogProps) {
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const upload = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLUListElement>(null);
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<ArtifactKind | "all">("all");
  const [items, setItems] = useState<Artifact[]>([]);
  const [content, setContent] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const selectedIds = new Set(selected.map((item) => item.revisionId));

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    (search.current ?? close.current)?.focus();
    return () => element?.close();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const options = { signal: controller.signal, headers: { "X-Organization-Id": orgId } };
    setLoading(true);
    setError("");
    const timer = window.setTimeout(async () => {
      try {
        if (revision) {
          const data = await api<{ artifact: { content: string } }>(`/api/artifacts/revisions/${revision.revisionId}`, options);
          if (!controller.signal.aborted) setContent(data.artifact.content);
        } else {
          const parameters = new URLSearchParams({ query: query.trim().slice(0, 200) });
          if (kind !== "all") parameters.set("kind", kind);
          const data = await api<{ artifacts: Artifact[] }>(`/api/artifacts?${parameters}`, options);
          if (!controller.signal.aborted) setItems(data.artifacts);
        }
      } catch (error) {
        if (!controller.signal.aborted) setError((error as Error).message);
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, revision || !query ? 0 : 150);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [attempt, kind, orgId, query, revision]);

  function moveResult(event: KeyboardEvent<HTMLElement>) {
    if (event.key === "Enter" && event.target instanceof HTMLButtonElement && results.current?.contains(event.target)) {
      event.preventDefault();
      event.target.click();
      return;
    }
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    const buttons = Array.from(results.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? []);
    if (!buttons.length) return;
    event.preventDefault();
    const index = buttons.findIndex((button) => button === document.activeElement);
    if (event.key === "ArrowUp" && index === 0) search.current?.focus();
    else if (event.key === "ArrowUp") buttons[index < 0 ? buttons.length - 1 : index - 1]?.focus();
    else buttons[Math.min(index + 1, buttons.length - 1)]?.focus();
  }

  function choose(artifacts: Artifact[]) {
    const combined = [...selected, ...artifacts.filter((item) => !selectedIds.has(item.revisionId))];
    if (combined.length > 64 || combined.reduce((sum, item) => sum + item.bytes, 0) > artifactContextLimit) {
      setError("Satu pesan dapat memakai hingga 64 artifact dengan total 400 KB. Lepas sebagian referensi lalu coba lagi.");
      return;
    }
    onPick(artifacts);
  }

  async function addFiles(files: File[]) {
    if (!files.length) return;
    setUploading(true);
    setError("");
    const uploaded: Artifact[] = [];
    const errors: string[] = [];
    try {
      for (const file of files) {
        try { uploaded.push(await uploadArtifact(file, orgId)); }
        catch (error) { errors.push((error as Error).message); }
      }
      if (errors.length) {
        setItems((previous) => [...uploaded, ...previous]);
        setError(errors.join(" "));
      } else {
        setItems((previous) => [...uploaded, ...previous]);
        choose(uploaded);
      }
    } finally { setUploading(false); }
  }

  async function download() {
    if (!revision) return;
    setDownloading(true);
    try {
      const response = await fetch(`/api/artifacts/revisions/${revision.revisionId}?download=1`, {
        credentials: "include", headers: { "X-Organization-Id": orgId },
      });
      if (!response.ok) throw new Error("Versi ini gagal diunduh. Buka kembali artifact dan coba lagi.");
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = revision.name.split("/").at(-1) ?? "artifact.txt";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      setError((error as Error).message);
    } finally { setDownloading(false); }
  }

  return (
    <dialog className="artifact-dialog" ref={dialog} aria-labelledby={titleId} onCancel={(event) => { event.preventDefault(); if (!uploading) onClose(); }}>
      <header className="artifact-dialog-head">
        <div>
          <h2 id={titleId}>{revision?.name ?? "Pilih artifact"}</h2>
          {revision && <p>Versi {revision.version}</p>}
        </div>
        <button ref={close} type="button" className="icon-button" aria-label="Tutup artifact" disabled={uploading} onClick={onClose}><X size={18} aria-hidden="true" /></button>
      </header>
      {!revision && (
        <div className="artifact-search-controls">
          <label className="artifact-search">
            <span>Cari artifact</span>
            <span className="artifact-search-field"><Search size={16} aria-hidden="true" /><input ref={search} type="search" value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={moveResult} maxLength={200} /></span>
          </label>
          <div role="group" aria-label="Filter artifact" className="artifact-filters">
            {([ ["all", "Semua"], ["document", "Dokumen"], ["code", "Kode"] ] as const).map(([value, label]) => (
              <button type="button" key={value} aria-pressed={kind === value} onClick={() => setKind(value)}>{label}</button>
            ))}
          </div>
        </div>
      )}
      <div className="artifact-dialog-body" aria-busy={loading || uploading}>
        {loading && <p role="status">Memuat artifact…</p>}
        {uploading && <p role="status">Mengunggah file…</p>}
        {error && <p role="alert" className="artifact-error">{error} {items.length === 0 && content === undefined && <button type="button" className="ghost" onClick={() => setAttempt((value) => value + 1)}>Muat ulang</button>}</p>}
        {!loading && revision && content !== undefined && (content.length ? <pre tabIndex={0}>{content}</pre> : <p>File ini kosong.</p>)}
        {!loading && !revision && !items.length && !error && <p>{query || kind !== "all" ? "Tidak ada artifact yang cocok." : "Belum ada artifact. Unggah file teks dari komputer."}</p>}
        {!loading && !revision && !!items.length && (
          <ul className="artifact-results" ref={results} onKeyDown={moveResult}>
            {items.map((item) => (
              <li key={item.revisionId}>
                <button type="button" className="artifact-row" disabled={selectedIds.has(item.revisionId) || uploading} onClick={() => choose([item])}>
                  <ArtifactIcon kind={item.kind} />
                  <span className="artifact-details"><strong>{item.name}</strong><span>Versi {item.version}{selectedIds.has(item.revisionId) ? " · Dipilih" : ""}</span></span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <footer className="artifact-dialog-actions">
        {revision ? (
          <>
            <button type="button" className="ghost" onClick={download} disabled={downloading || content === undefined}><Download size={16} aria-hidden="true" /> {downloading ? "Mengunduh…" : "Unduh"}</button>
            <button type="button" onClick={() => choose([revision])} disabled={selectedIds.has(revision.revisionId) || content === undefined}>{selectedIds.has(revision.revisionId) ? "Sudah dilampirkan" : "Lampirkan versi ini"}</button>
          </>
        ) : (
          <>
            <button type="button" className="ghost" onClick={() => upload.current?.click()} disabled={uploading}><Upload size={16} aria-hidden="true" /> Unggah file teks</button>
            <input ref={upload} type="file" accept={artifactExtensions.map((extension) => `.${extension}`).join(",")} multiple hidden onChange={(event) => { void addFiles(Array.from(event.target.files ?? [])); event.target.value = ""; }} />
          </>
        )}
      </footer>
    </dialog>
  );
}
