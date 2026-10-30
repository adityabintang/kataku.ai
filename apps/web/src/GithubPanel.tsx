import { ArrowLeft, ChevronRight, Lock, Search, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api";

/** Octicons mark-github. lucide-react no longer ships brand icons, so the mark is inlined. */
export function GithubMark({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" />
    </svg>
  );
}

type Repo = {
  id: number;
  fullName: string;
  owner: string;
  name: string;
  private: boolean;
  defaultBranch: string;
  canPush: boolean;
};

export type PickedRepo = { fullName: string; branch: string; canPush: boolean };

type Status =
  | { phase: "loading" }
  | { phase: "error"; message: string }
  | { phase: "disabled" }
  | { phase: "disconnected"; installUrl: string }
  | { phase: "connected"; login: string; installUrl: string };

function toStatus(s: any): Status {
  if (!s.enabled) return { phase: "disabled" };
  if (!s.connected) return { phase: "disconnected", installUrl: s.installUrl ?? "" };
  return { phase: "connected", login: s.login, installUrl: s.installUrl ?? "" };
}

const CONNECT_TIMEOUT_MS = 5 * 60_000;

export default function GithubPanel({
  codingEnabled,
  onPick,
  onClose,
  onEnableCoding,
}: {
  codingEnabled: boolean;
  onPick: (repo: PickedRepo) => void;
  onClose: () => void;
  onEnableCoding: () => void;
}) {
  const [status, setStatus] = useState<Status>({ phase: "loading" });
  const [connecting, setConnecting] = useState(false);
  const [connectErr, setConnectErr] = useState("");
  const [repos, setRepos] = useState<Repo[] | null>(null);
  const [reposErr, setReposErr] = useState("");
  const [query, setQuery] = useState("");
  const [sel, setSel] = useState<Repo | null>(null);
  const [branches, setBranches] = useState<string[] | null>(null);
  const [branchErr, setBranchErr] = useState("");
  const [branch, setBranch] = useState("");
  const popupRef = useRef<Window | null>(null);

  const loadStatus = useCallback(async () => {
    setStatus({ phase: "loading" });
    try {
      setStatus(toStatus(await api("/api/github/status")));
    } catch (e: any) {
      setStatus({ phase: "error", message: e.message });
    }
  }, []);
  useEffect(() => {
    loadStatus();
  }, [loadStatus]);

  const loadRepos = useCallback(async () => {
    setReposErr("");
    setRepos(null);
    try {
      const d = await api("/api/github/repos");
      setRepos(d.repos);
    } catch (e: any) {
      setReposErr(e.message);
    }
  }, []);
  const connected = status.phase === "connected";
  useEffect(() => {
    if (connected) loadRepos();
  }, [connected, loadRepos]);

  // GitHub redirects the popup to the server, which can only tell us by message; polling covers a blocked message.
  useEffect(() => {
    if (!connecting) return;
    const started = Date.now();
    const tick = async () => {
      try {
        const s = await api("/api/github/status");
        if (s.connected) {
          setStatus(toStatus(s));
          setConnecting(false);
          return;
        }
      } catch {
        // Keep waiting; the next tick retries.
      }
      if (Date.now() - started > CONNECT_TIMEOUT_MS) {
        setConnecting(false);
        setConnectErr("Waktu habis. Hubungkan GitHub lagi.");
      }
    };
    const id = setInterval(tick, 2000);
    const onMsg = (e: MessageEvent) => {
      if (e.source === popupRef.current && e.data?.type === "kataku-github") tick();
    };
    window.addEventListener("message", onMsg);
    return () => {
      clearInterval(id);
      window.removeEventListener("message", onMsg);
    };
  }, [connecting]);

  async function connect() {
    setConnectErr("");
    // Open first, navigate after the fetch: opening inside an await is treated as an unsolicited popup.
    const popup = window.open("about:blank", "kataku-github", "width=640,height=780");
    if (!popup) {
      setConnectErr("Popup diblokir browser. Izinkan popup untuk situs ini, lalu coba lagi.");
      return;
    }
    popupRef.current = popup;
    setConnecting(true);
    try {
      const d = await api("/api/github/connect", { method: "POST" });
      popup.location.href = d.url;
    } catch (e: any) {
      popup.close();
      setConnecting(false);
      setConnectErr(e.message);
    }
  }

  function cancelConnect() {
    popupRef.current?.close();
    setConnecting(false);
  }

  async function disconnect() {
    try {
      await api("/api/github/connection", { method: "DELETE" });
    } catch (e: any) {
      setReposErr(e.message);
      return;
    }
    const url = status.phase === "connected" ? status.installUrl : "";
    setRepos(null);
    setSel(null);
    setStatus({ phase: "disconnected", installUrl: url });
  }

  async function chooseRepo(r: Repo) {
    setSel(r);
    setBranches(null);
    setBranchErr("");
    setBranch(r.defaultBranch);
    try {
      const d = await api(
        `/api/github/repos/${encodeURIComponent(r.owner)}/${encodeURIComponent(r.name)}/branches`,
      );
      const names: string[] = d.branches;
      const ordered = names.includes(r.defaultBranch)
        ? [r.defaultBranch, ...names.filter((n) => n !== r.defaultBranch)]
        : names;
      setBranches(ordered);
      if (!ordered.includes(r.defaultBranch) && ordered[0]) setBranch(ordered[0]);
    } catch (e: any) {
      setBranchErr(e.message);
    }
  }

  const q = query.trim().toLowerCase();
  const visible = (repos ?? []).filter((r) => r.fullName.toLowerCase().includes(q));
  const installUrl =
    status.phase === "connected" || status.phase === "disconnected" ? status.installUrl : "";

  return (
    <section
      id="github-panel"
      className="skills-panel github-panel"
      aria-label="Tambah dari GitHub"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="skills-panel-head">
        {sel && (
          <button
            type="button"
            className="icon-button"
            aria-label="Kembali ke daftar repositori"
            onClick={() => setSel(null)}
          >
            <ArrowLeft size={14} aria-hidden="true" />
          </button>
        )}
        <strong>Tambah dari GitHub</strong>
        <span>{status.phase === "connected" ? `@${status.login}` : ""}</span>
        <button
          type="button"
          className="icon-button"
          aria-label="Tutup panel GitHub"
          onClick={onClose}
        >
          <X size={14} aria-hidden="true" />
        </button>
      </div>

      {status.phase === "loading" && (
        <p className="empty-note" role="status">
          Memeriksa koneksi GitHub...
        </p>
      )}

      {status.phase === "error" && (
        <div className="github-block">
          <p className="error" role="alert">
            {status.message}
          </p>
          <button type="button" className="small" onClick={loadStatus}>
            Coba lagi
          </button>
        </div>
      )}

      {status.phase === "disabled" && (
        <p className="empty-note">
          Integrasi GitHub belum dikonfigurasi di server. Isi GITHUB_CLIENT_ID,
          GITHUB_CLIENT_SECRET, dan GITHUB_APP_SLUG, lalu jalankan ulang server.
        </p>
      )}

      {status.phase === "disconnected" && (
        <div className="github-block">
          <p>
            Hubungkan akun GitHub supaya agent bisa membaca dan mengedit kode di sandbox, lalu
            mengirim perubahan ke repositori yang kamu pilih. Kamu menentukan sendiri repositori
            mana yang boleh diakses.
          </p>
          {connectErr && (
            <p className="error" role="alert">
              {connectErr}
            </p>
          )}
          {connecting ? (
            <div className="github-actions">
              <button type="button" className="primary" disabled>
                Menunggu GitHub...
              </button>
              <button type="button" className="ghost small" onClick={cancelConnect}>
                Batal
              </button>
            </div>
          ) : (
            <div className="github-actions">
              <button type="button" className="primary" onClick={connect}>
                <GithubMark /> Hubungkan GitHub
              </button>
            </div>
          )}
        </div>
      )}

      {connected && !sel && (
        <>
          <label className="skill-search">
            <span className="visually-hidden">Cari repositori</span>
            <Search size={14} aria-hidden="true" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Cari repositori, misalnya kataku"
              autoFocus
            />
          </label>
          <div className="skill-list">
            {reposErr ? (
              <div className="github-block">
                <p className="error" role="alert">
                  {reposErr}
                </p>
                <div className="github-actions">
                  <button type="button" className="small" onClick={loadRepos}>
                    Coba lagi
                  </button>
                  <button type="button" className="ghost small" onClick={disconnect}>
                    Hubungkan ulang
                  </button>
                </div>
              </div>
            ) : repos === null ? (
              <p className="empty-note" role="status">
                Memuat repositori...
              </p>
            ) : repos.length === 0 ? (
              <p className="empty-note">
                Belum ada repositori yang diizinkan. Pasang GitHub App di repositori yang ingin
                dipakai, lalu buka panel ini lagi.
              </p>
            ) : visible.length === 0 ? (
              <p className="empty-note">Tidak ada repositori yang cocok dengan "{query.trim()}".</p>
            ) : (
              visible.map((r) => (
                <button
                  type="button"
                  className="skill-row"
                  key={r.id}
                  onClick={() => chooseRepo(r)}
                >
                  <span className="skill-icon" aria-hidden="true">
                    {r.private ? <Lock size={16} /> : <GithubMark />}
                  </span>
                  <span className="skill-text">
                    <strong>{r.fullName}</strong>
                    <span>
                      {r.private ? "Privat" : "Publik"} · branch {r.defaultBranch}
                      {r.canPush ? "" : " · hanya baca"}
                    </span>
                  </span>
                  <span className="skill-state" aria-hidden="true">
                    <ChevronRight size={16} />
                  </span>
                </button>
              ))
            )}
          </div>
        </>
      )}

      {connected && sel && (
        <div className="github-block">
          <div className="github-repo-head">
            <span className="skill-icon" aria-hidden="true">
              {sel.private ? <Lock size={16} /> : <GithubMark />}
            </span>
            <strong>{sel.fullName}</strong>
          </div>
          <label>
            Branch awal
            <select
              value={branch}
              onChange={(e) => setBranch(e.target.value)}
              disabled={!branches}
              autoFocus
            >
              {(branches ?? [sel.defaultBranch]).map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </select>
          </label>
          {!branches && !branchErr && (
            <p className="empty-note" role="status">
              Memuat branch...
            </p>
          )}
          {branchErr && (
            <p className="error" role="alert">
              {branchErr}
            </p>
          )}
          {!sel.canPush && (
            <p className="github-note">
              Kamu hanya punya akses baca ke repositori ini, jadi agent tidak bisa mengirim
              perubahan.
            </p>
          )}
          {!codingEnabled && (
            <div className="github-note">
              <p>
                Coding tools belum aktif untuk agent ini. Tanpa itu agent tidak bisa meng-clone atau
                mengedit repositori.
              </p>
              <button type="button" className="small" onClick={onEnableCoding}>
                Buka pengaturan agent
              </button>
            </div>
          )}
          <div className="github-actions">
            <button
              type="button"
              className="primary"
              disabled={!codingEnabled || !branches || !branch}
              onClick={() => onPick({ fullName: sel.fullName, branch, canPush: sel.canPush })}
            >
              Pakai repositori ini
            </button>
          </div>
        </div>
      )}

      {connected && (
        <div className="skills-panel-foot">
          <span>Push selalu menunggu persetujuanmu.</span>
          <span className="github-foot-actions">
            {installUrl && (
              <a href={installUrl} target="_blank" rel="noopener noreferrer">
                Atur repositori
              </a>
            )}
            <button type="button" onClick={disconnect}>
              Putuskan
            </button>
          </span>
        </div>
      )}
    </section>
  );
}
