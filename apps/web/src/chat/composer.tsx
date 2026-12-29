/** Prompt input, attachment chips and the model selector. */
import { ArrowUp, Check, ChevronDown, CircleAlert, Search, Square, X } from "lucide-react";
import {
  type ClipboardEvent,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { api } from "../api";
import { cx } from "./primitives";

export function Attachment({
  icon,
  name,
  meta,
  state = "ready",
  progress,
  onOpen,
  removeLabel,
  onRemove,
}: {
  icon: ReactNode;
  name: string;
  meta?: string;
  state?: "loading" | "ready" | "failed";
  /** 0 to 100, only when the number of files read is known. */
  progress?: number;
  onOpen?: () => void;
  removeLabel?: string;
  onRemove?: () => void;
}) {
  const body = (
    <>
      <span className="ai-attachment-icon" aria-hidden="true">
        {state === "failed" ? <CircleAlert size={16} /> : icon}
      </span>
      <span className="ai-attachment-text">
        <strong>{name}</strong>
        {meta && <span className={cx(state === "loading" && "ai-shimmer")}>{meta}</span>}
        {state === "loading" && progress !== undefined && (
          <span className="ai-attachment-bar" aria-hidden="true">
            <span style={{ width: `${progress}%` }} />
          </span>
        )}
      </span>
    </>
  );
  return (
    <li className={`ai-attachment is-${state}`}>
      {onOpen ? (
        <button type="button" className="ai-attachment-body" onClick={onOpen}>
          {body}
        </button>
      ) : (
        <span className="ai-attachment-body">{body}</span>
      )}
      {onRemove && (
        <button type="button" className="ai-icon-button" aria-label={removeLabel ?? `Lepas ${name}`} onClick={onRemove}>
          <X size={14} aria-hidden="true" />
        </button>
      )}
    </li>
  );
}

export function PromptInput({
  textareaRef,
  value,
  onChange,
  onSubmit,
  onPasteFiles,
  placeholder,
  disabled,
  attachments,
  tools,
  status,
  busy,
  onStop,
  canSend,
  sendLabel,
}: {
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  value: string;
  onChange: (value: string, caret: number) => void;
  onSubmit: () => void;
  onPasteFiles?: (files: File[]) => void;
  placeholder: string;
  disabled: boolean;
  attachments?: ReactNode;
  /** Controls on the left of the toolbar. */
  tools: ReactNode;
  /** Indicators next to the send button. */
  status?: ReactNode;
  /** A reply is being produced: the send button becomes a stop button. */
  busy: boolean;
  onStop: () => void;
  canSend: boolean;
  sendLabel: string;
}) {
  useLayoutEffect(() => {
    const element = textareaRef.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight, 180)}px`;
  }, [value, textareaRef]);
  return (
    <form
      className="composer ai-prompt"
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        if (canSend) onSubmit();
      }}
    >
      {attachments}
      <textarea
        ref={textareaRef}
        value={value}
        onChange={(event) => onChange(event.target.value, event.target.selectionStart)}
        onKeyDown={(event: KeyboardEvent<HTMLTextAreaElement>) => {
          // Enter while an input method is composing only confirms the characters.
          if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
          event.preventDefault();
          if (canSend) onSubmit();
        }}
        onPaste={(event: ClipboardEvent<HTMLTextAreaElement>) => {
          const files = Array.from(event.clipboardData.files);
          if (!files.length || !onPasteFiles) return;
          event.preventDefault();
          onPasteFiles(files);
        }}
        placeholder={placeholder}
        aria-label="Pesan untuk agent"
        disabled={disabled}
        rows={1}
      />
      <div className="ai-prompt-bar">
        {tools}
        <span className="ai-spacer" />
        {status}
        {busy ? (
          <button type="button" key="stop" className="ai-send" aria-label="Hentikan agent" title="Hentikan" onClick={onStop}>
            <Square size={14} aria-hidden="true" fill="currentColor" />
          </button>
        ) : (
          <button type="submit" key="send" className="ai-send" disabled={!canSend} aria-label={sendLabel} title={sendLabel}>
            <ArrowUp size={18} aria-hidden="true" />
          </button>
        )}
      </div>
    </form>
  );
}

type AgentModel = {
  id: string;
  modelConfig?: { model?: string; baseUrl?: string; providerName?: string; [key: string]: unknown };
};

export function ModelSelector<T extends AgentModel>({
  agent,
  onSaved,
  onOpenSettings,
  loadModels,
  saveModel,
}: {
  agent: T | null;
  onSaved: (agent: T) => void;
  onOpenSettings: () => void;
  /** Overrides the request, for the component gallery. */
  loadModels?: () => Promise<{ models: string[]; connected: boolean; catalogAvailable?: boolean }>;
  saveModel?: (model: string) => Promise<T>;
}) {
  const [open, setOpen] = useState(false);
  const [models, setModels] = useState<string[] | null>(null);
  const [catalogAvailable, setCatalogAvailable] = useState(true);
  const [connectedFlag, setConnectedFlag] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [saving, setSaving] = useState<string | null>(null);
  const [saveError, setSaveError] = useState("");
  const [query, setQuery] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const current = agent?.modelConfig?.model ?? "";

  const load = useCallback(async () => {
    if (!agent) return;
    setLoading(true);
    setLoadError("");
    try {
      const data = loadModels ? await loadModels() : await api(`/api/agents/${agent.id}/models`);
      setModels(Array.isArray(data.models) ? data.models : []);
      setConnectedFlag(data.connected === true);
      setCatalogAvailable(data.catalogAvailable !== false);
    } catch (error) {
      setModels([]);
      setConnectedFlag(null);
      setLoadError((error as Error).message || "Gagal memuat daftar model.");
    } finally {
      setLoading(false);
    }
  }, [agent, loadModels]);

  const close = () => {
    setOpen(false);
    setQuery("");
    trigger.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    if (models === null && !loading) void load();
    const down = (event: MouseEvent) => {
      const target = event.target as Node;
      if (panel.current?.contains(target) || trigger.current?.contains(target)) return;
      setOpen(false);
    };
    const key = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        close();
        return;
      }
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      const items = Array.from(panel.current?.querySelectorAll<HTMLElement>('[role="option"]:not([disabled])') ?? []);
      if (!items.length) return;
      event.preventDefault();
      const index = items.indexOf(document.activeElement as HTMLElement);
      const next = event.key === "ArrowDown" ? (index + 1) % items.length : (index <= 0 ? items.length : index) - 1;
      items[next]!.focus();
    };
    document.addEventListener("mousedown", down);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("mousedown", down);
      document.removeEventListener("keydown", key);
    };
  }, [open, models, loading, load]);

  async function pick(model: string) {
    if (!agent || saving) return;
    if (model === current) return close();
    setSaving(model);
    setSaveError("");
    try {
      const saved = saveModel
        ? await saveModel(model)
        : (await api<{ agent: T }>(`/api/agents/${agent.id}`, {
            method: "PATCH",
            body: JSON.stringify({ modelConfig: { ...agent.modelConfig, model } }),
          })).agent;
      onSaved(saved);
      close();
    } catch (error) {
      setSaveError((error as Error).message || "Gagal menyimpan model.");
    } finally {
      setSaving(null);
    }
  }

  const connected = Boolean(agent?.modelConfig?.baseUrl) && connectedFlag !== false;
  const list = models ?? [];
  const all = current && !list.includes(current) ? [current, ...list] : list;
  const shown = all.filter((model) => model.toLowerCase().includes(query.trim().toLowerCase()));
  const settingsLink = (label: string) => (
    <button
      type="button"
      className="model-settings-link"
      onClick={() => {
        setOpen(false);
        onOpenSettings();
      }}
    >
      {label}
    </button>
  );
  return (
    <div className="ai-model">
      <button
        type="button"
        ref={trigger}
        className="ai-pill"
        disabled={!agent}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={current ? `Model aktif: ${current}` : "Pilih model"}
        onClick={() => setOpen(!open)}
      >
        <span>{current || "Pilih model"}</span>
        <ChevronDown size={13} aria-hidden="true" />
      </button>
      {open && agent && (
        <div className="model-panel" ref={panel} role="dialog" aria-label="Pilih model">
          <div className="model-panel-head">
            <strong>Model terhubung</strong>
            <span>{agent.modelConfig?.providerName || "Custom"}</span>
          </div>
          {!connected ? (
            <>
              <p className="empty-note">
                {connectedFlag === false && agent.modelConfig?.baseUrl
                  ? "Kunci API belum tersimpan untuk agent ini. Simpan kunci API di Pengaturan dulu."
                  : "Provider belum dihubungkan. Isi URL provider dan kunci API di Pengaturan dulu."}
              </p>
              {settingsLink("Buka Pengaturan provider")}
            </>
          ) : loading || models === null ? (
            <p className="empty-note" role="status">Memuat daftar model...</p>
          ) : loadError ? (
            <>
              <p className="error" role="alert">{loadError}</p>
              <div className="row">
                <button type="button" className="small" onClick={() => { setModels(null); void load(); }}>
                  Coba lagi
                </button>
                {settingsLink("Buka Pengaturan")}
              </div>
            </>
          ) : all.length === 0 ? (
            <>
              <p className="empty-note">
                Provider terhubung, tapi belum ada model yang dipilih. Isi ID model manual di Pengaturan.
              </p>
              {settingsLink("Buka Pengaturan provider")}
            </>
          ) : (
            <>
              <label className="skill-search">
                <span className="visually-hidden">Cari model</span>
                <Search size={14} aria-hidden="true" />
                <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Cari model" autoFocus />
              </label>
              {shown.length ? (
                <div className="model-list" role="listbox" aria-label="Daftar model">
                  {shown.map((model) => (
                    <button
                      type="button"
                      key={model}
                      role="option"
                      aria-selected={model === current}
                      className={cx("model-row", model === current && "active")}
                      disabled={saving !== null}
                      onClick={() => pick(model)}
                    >
                      <span className="model-row-name">{model}</span>
                      {saving === model ? (
                        <span className="model-row-state">Menyimpan...</span>
                      ) : model === current ? (
                        <Check size={15} aria-hidden="true" />
                      ) : null}
                    </button>
                  ))}
                </div>
              ) : (
                <p className="empty-note" role="status">Tidak ada model yang cocok dengan “{query}”.</p>
              )}
            </>
          )}
          {saveError && <span className="error" role="alert">{saveError}</span>}
          {!catalogAvailable && models !== null && !loadError && connected && (
            <p className="empty-note">
              Provider ini tidak menyediakan daftar model, jadi yang tampil adalah model dari Pengaturan.
            </p>
          )}
          <div className="model-panel-foot">
            <span>Model tersimpan ke agent ini dan langsung dipakai untuk chat.</span>
          </div>
        </div>
      )}
    </div>
  );
}
