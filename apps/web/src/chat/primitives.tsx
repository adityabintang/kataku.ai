/**
 * Shared chat building blocks. Every expandable line in a response is a `Trace`:
 * a plain line when it has nothing to open, a button with `aria-expanded` when it does.
 */
import {
  Ban,
  Check,
  ChevronRight,
  CircleAlert,
  Clock,
  Copy,
  LoaderCircle,
  Square,
} from "lucide-react";
import { memo, type ReactNode, useEffect, useId, useState } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import { highlightCode } from "./highlight";
import remarkGfm from "remark-gfm";
import type { ViewStatus } from "./run-view";

export const statusText: Record<ViewStatus, string> = {
  running: "berjalan",
  done: "selesai",
  failed: "gagal",
  approval_required: "menunggu persetujuan",
  rejected: "ditolak",
  expired: "kedaluwarsa",
  stopped: "dihentikan",
};

const TOOL_LABELS: Record<string, string> = {
  apply_patch: "Mengubah file",
  command_run: "Menjalankan perintah",
  computer_use: "Membuka halaman web",
  delegate_to_agent: "Mendelegasikan tugas",
  file_list: "Membaca daftar file",
  file_read: "Membaca file",
  file_search: "Mencari di file",
  git_commit: "Membuat commit",
  git_diff: "Memeriksa perubahan",
  git_push: "Mengirim perubahan",
  git_status: "Memeriksa status Git",
  install_skill: "Memasang skill",
  read_document: "Membaca dokumen",
  remember: "Menyimpan memori",
  run_shell_command: "Menyiapkan perintah shell",
  save_document: "Menyimpan dokumen",
  save_output_file: "Menyimpan file",
  search_memory: "Mencari memori",
  start_project: "Menyiapkan proyek",
  web_search: "Mencari di web",
  workspace_create: "Menyiapkan workspace",
  workspace_destroy: "Menghapus workspace",
  workspace_open: "Membuka workspace",
  workspace_stop: "Menghentikan workspace",
};

export const toolLabel = (name?: string) => (name && TOOL_LABELS[name]) || name || "Langkah";

export function formatDuration(ms?: number): string | null {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return null;
  if (ms < 1000) return `${Math.round(ms)} md`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1).replace(".", ",")} dtk`;
  return `${Math.floor(ms / 60_000)} mnt ${Math.round((ms % 60_000) / 1000)} dtk`;
}

export function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toLocaleString("id-ID", { maximumFractionDigits: 1 })} MB`;
}

export const cx = (...names: (string | false | null | undefined)[]) => names.filter(Boolean).join(" ");

export function StatusIcon({ status }: { status: ViewStatus | "pending" }) {
  const Icon = status === "running" ? LoaderCircle
    : status === "done" ? Check
      : status === "failed" ? CircleAlert
        : status === "rejected" ? Ban
          : status === "stopped" ? Square
            : Clock;
  return <Icon className={`ai-status-icon is-${status}`} size={14} aria-hidden="true" />;
}

/** Open state that follows `auto` until the reader toggles it. */
export function useAutoOpen(auto: boolean): [boolean, () => void] {
  const [choice, setChoice] = useState<boolean | null>(null);
  const open = choice ?? auto;
  return [open, () => setChoice(!open)];
}

export function Trace({
  icon,
  title,
  meta,
  open,
  onToggle,
  defaultOpen = false,
  shimmer = false,
  children,
  className,
}: {
  icon?: ReactNode;
  title: ReactNode;
  meta?: ReactNode;
  open?: boolean;
  onToggle?: () => void;
  defaultOpen?: boolean;
  shimmer?: boolean;
  children?: ReactNode;
  className?: string;
}) {
  const [own, toggleOwn] = useAutoOpen(defaultOpen);
  const contentId = useId();
  const expanded = open ?? own;
  const hasContent = Boolean(children);
  const line = (
    <>
      {icon && <span className="ai-trace-icon">{icon}</span>}
      <span className="ai-trace-text">
        <span className={cx("ai-trace-title", shimmer && "ai-shimmer")}>{title}</span>
        {meta && <span className="ai-trace-meta">{meta}</span>}
      </span>
    </>
  );
  return (
    <div className={cx("ai-trace", className)}>
      {hasContent ? (
        <button
          type="button"
          className="ai-trace-line"
          aria-expanded={expanded}
          aria-controls={expanded ? contentId : undefined}
          onClick={onToggle ?? toggleOwn}
        >
          {line}
          <ChevronRight className="ai-chevron" size={14} aria-hidden="true" />
        </button>
      ) : (
        <div className="ai-trace-line">{line}</div>
      )}
      {hasContent && expanded && (
        <div className="ai-trace-content" id={contentId}>
          {children}
        </div>
      )}
    </div>
  );
}

export function CopyButton({ text, label = "Salin" }: { text: string | (() => Promise<string>); label?: string }) {
  const [state, setState] = useState<"idle" | "done" | "failed">("idle");
  useEffect(() => {
    if (state === "idle") return;
    const timer = setTimeout(() => setState("idle"), 2000);
    return () => clearTimeout(timer);
  }, [state]);
  return (
    <>
      <button
        type="button"
        className="ai-icon-button"
        aria-label={label}
        title={label}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(typeof text === "string" ? text : await text());
            setState("done");
          } catch {
            setState("failed");
          }
        }}
      >
        {state === "done" ? <Check size={14} aria-hidden="true" />
          : state === "failed" ? <CircleAlert size={14} aria-hidden="true" />
            : <Copy size={14} aria-hidden="true" />}
      </button>
      <span className="visually-hidden" role="status">
        {state === "done" ? "Tersalin." : state === "failed" ? "Gagal menyalin. Salin teksnya secara manual." : ""}
      </span>
    </>
  );
}

export function CodeBlock({ code, label, copy = true }: { code: string; label?: string; copy?: boolean }) {
  return (
    <figure className="ai-code">
      {(label || copy) && (
        <figcaption>
          <span>{label}</span>
          {copy && <CopyButton text={code} label={label ? `Salin ${label.toLowerCase()}` : "Salin"} />}
        </figcaption>
      )}
      <pre tabIndex={0} aria-label={label}>
        <code>{code}</code>
      </pre>
    </figure>
  );
}

export function Card({
  icon,
  title,
  description,
  actions,
  children,
  label,
  className,
}: {
  icon?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
  label?: string;
  className?: string;
}) {
  return (
    <section className={cx("ai-card", className)} aria-label={label}>
      <header className="ai-card-head">
        {icon && <span className="ai-card-icon" aria-hidden="true">{icon}</span>}
        <div className="ai-card-titles">
          <strong>{title}</strong>
          {description && <span>{description}</span>}
        </div>
        {actions && <div className="ai-card-actions">{actions}</div>}
      </header>
      {children && <div className="ai-card-body">{children}</div>}
    </section>
  );
}

const markdownComponents: Components = {
  h1: ({ children }) => <h3 className="answer-h">{children}</h3>,
  h2: ({ children }) => <h3 className="answer-h">{children}</h3>,
  h3: ({ children }) => <h3 className="answer-h">{children}</h3>,
  h4: ({ children }) => <h4 className="answer-h4">{children}</h4>,
  h5: ({ children }) => <h4 className="answer-h4">{children}</h4>,
  h6: ({ children }) => <h4 className="answer-h4">{children}</h4>,
  a: ({ href, children }) => (
    <a
      className="answer-link"
      href={href}
      {...(href && /^https?:\/\//i.test(href) ? { target: "_blank", rel: "noreferrer noopener" } : {})}
    >
      {children}
    </a>
  ),
  pre: ({ node, children }) => {
    const code = node?.children[0];
    if (code?.type !== "element" || code.children[0]?.type !== "text") return <pre>{children}</pre>;
    const language = /language-([^\s,]+)/.exec(String(code.properties.className ?? ""))?.[1] ?? "";
    const text = code.children[0].value.replace(/\n$/, "");
    return (
      <figure className="ai-code answer-fence">
        <figcaption><span>{language || "Kode"}</span><CopyButton text={text} label="Salin kode" /></figcaption>
        <pre className="answer-pre" tabIndex={0}>
          <code className="answer-code-block">{highlightCode(text, language.toLowerCase())}</code>
        </pre>
      </figure>
    );
  },
  code: ({ className, children }) => (
    <code className={className ? `answer-code-block ${className}` : "answer-code"}>{children}</code>
  ),
  table: ({ children }) => (
    <div className="answer-table-wrap">
      <table className="answer-table">{children}</table>
    </div>
  ),
  input: ({ checked, ...props }) => (
    <input {...props} type="checkbox" checked={!!checked} readOnly className="answer-checkbox" />
  ),
};

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="answer-md">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
        {text}
      </ReactMarkdown>
    </div>
  );
});
