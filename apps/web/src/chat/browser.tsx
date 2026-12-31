import { useEffect, useRef, useState, type MouseEvent } from "react";
import type { BrowserActivity } from "@kataku/shared-types";
import { api, getOrgId } from "../api";
import { formatDuration } from "./primitives";
import "./browser.css";

type Screenshot = {
  id: string;
  runId: string;
  conversationId: string;
  pageUrl: string;
  pageTitle: string;
  width: number;
  height: number;
  sizeBytes: number;
  createdAt: string;
};
const actionLabels: Record<string, string> = {
  open_url: "Membuka halaman",
  snapshot: "Membaca halaman",
  extract_text: "Mengekstrak teks",
  get_links: "Membaca tautan",
  click: "Mengikuti tautan",
  scroll: "Menggulir halaman",
  wait: "Menunggu halaman",
  go_back: "Kembali",
  screenshot: "Mengambil screenshot",
  close: "Menutup browser",
};
export function BrowserActivityList({
  activities = [],
}: {
  activities?: Array<{ id: string; at: string; activity: BrowserActivity }>;
}) {
  if (!activities.length) return null;
  return (
    <ol className="ai-browser-activity" aria-label="Aktivitas browser">
      {activities.map(({ id, activity: a }) => (
        <li key={id}>
          <span>{actionLabels[a.action] ?? a.action}</span>
          <small>
            {a.engine === "http" ? "HTTP" : a.engine === "blood" ? "Blood Browser" : "Chromium"} ·{" "}
            {formatDuration(a.durationMs)}
          </small>
          {a.url && (
            <a href={a.url} target="_blank" rel="noopener noreferrer">
              {a.title || a.url}
            </a>
          )}
          {a.fallbackReason && <small>Beralih engine: {a.fallbackReason}</small>}
        </li>
      ))}
    </ol>
  );
}
function ScreenshotCard({ item, organizationId }: { item: Screenshot; organizationId: string }) {
  const [url, setUrl] = useState(""),
    [error, setError] = useState(""),
    [attempt, setAttempt] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null),
    trigger = useRef<HTMLButtonElement>(null),
    opener = useRef<HTMLButtonElement | null>(null);
  const open = (event: MouseEvent<HTMLButtonElement>) => {
    opener.current = event.currentTarget;
    dialog.current?.showModal();
  };
  useEffect(() => {
    let disposed = false,
      objectUrl = "";
    const abort = new AbortController();
    setUrl("");
    setError("");
    fetch(`/api/browser/screenshots/${item.id}`, {
      credentials: "include",
      headers: { "X-Organization-Id": organizationId },
      signal: abort.signal,
      cache: "no-store",
    })
      .then(async (response) => {
        if (!response.ok) throw new Error("Screenshot tidak dapat dimuat.");
        const blob = await response.blob();
        if (blob.type !== "image/png" || blob.size > 5242880)
          throw new Error("Screenshot tidak valid.");
        return blob;
      })
      .then((blob) => {
        if (!disposed) {
          objectUrl = URL.createObjectURL(blob);
          setUrl(objectUrl);
        }
      })
      .catch((e) => {
        if (!disposed && e.name !== "AbortError")
          setError("Screenshot belum tersedia. Coba muat ulang.");
      });
    return () => {
      disposed = true;
      abort.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [item.id, organizationId, attempt]);
  return (
    <figure className="ai-browser-capture">
      <figcaption>
        {item.pageTitle || "Screenshot halaman"}
        <small>
          {item.width} × {item.height} · PNG
        </small>
      </figcaption>
      <div role="status">{!url && !error ? "Memuat screenshot…" : ""}</div>
      {error && (
        <p role="alert">
          {error}{" "}
          <button type="button" onClick={() => setAttempt((n) => n + 1)}>
            Muat ulang
          </button>
        </p>
      )}
      {url && (
        <>
          <button
            ref={trigger}
            type="button"
            className="ai-browser-thumbnail"
            onClick={open}
            aria-label={`Perbesar screenshot ${item.pageTitle || "halaman"}`}
          >
            <img
              src={url}
              alt={`Screenshot ${item.pageTitle || "halaman web"}`}
              width={item.width}
              height={item.height}
            />
          </button>
          <div className="ai-browser-capture-actions">
            <button type="button" onClick={open}>
              Perbesar
            </button>
            <a href={url} download={`screenshot-${item.id}.png`}>
              Unduh PNG
            </a>
            <a href={item.pageUrl} target="_blank" rel="noopener noreferrer">
              Buka sumber
            </a>
          </div>
          <dialog
            ref={dialog}
            className="ai-browser-dialog"
            aria-label={`Preview screenshot ${item.pageTitle || "halaman"}`}
            onClose={() => opener.current?.focus()}
          >
            <div className="ai-browser-dialog-actions">
              <span>{item.pageTitle || "Screenshot halaman"}</span>
              <a href={url} download={`screenshot-${item.id}.png`}>
                Unduh PNG
              </a>
              <button type="button" autoFocus onClick={() => dialog.current?.close()}>
                Tutup
              </button>
            </div>
            <img
              src={url}
              alt={`Screenshot diperbesar: ${item.pageTitle || "halaman web"}`}
              width={item.width}
              height={item.height}
            />
          </dialog>
        </>
      )}
    </figure>
  );
}
export function BrowserScreenshots({
  runId,
  revision,
  active,
}: {
  runId: string;
  revision: number;
  active: boolean;
}) {
  const organizationId = getOrgId();
  const [result, setResult] = useState<{ key: string; items: Screenshot[] }>({
    key: "",
    items: [],
  });
  const [error, setError] = useState("");
  const key = organizationId + ":" + runId;
  useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const abort = new AbortController();
    setError("");
    const refresh = async () => {
      try {
        const data = await api<{ screenshots: Screenshot[] }>(
          `/api/browser/runs/${runId}/screenshots`,
          { signal: abort.signal },
        );
        if (!disposed) setResult({ key, items: data.screenshots });
      } catch (e) {
        if (!disposed && !(e instanceof Error && e.name === "AbortError"))
          setError("Screenshot tidak dapat dimuat.");
      } finally {
        if (!disposed && active) timer = setTimeout(refresh, 3000);
      }
    };
    void refresh();
    return () => {
      disposed = true;
      abort.abort();
      clearTimeout(timer);
    };
  }, [key, runId, revision, active]);
  const items = result.key === key ? result.items : [];
  return (
    <section className="ai-browser-screenshots" aria-label="Screenshot browser">
      <div role="status">{error}</div>
      {items.map((item) => (
        <ScreenshotCard key={key + ":" + item.id} item={item} organizationId={organizationId} />
      ))}
    </section>
  );
}
