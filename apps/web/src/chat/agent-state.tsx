/** Live state of a run: plan, queue, sources and context window use. */
import { Check, Circle, CircleDot, Globe, ListTodo, Route } from "lucide-react";
import type { ContextUsage, Plan as PlanData, PlanStatus, SourceLink, Todo } from "@kataku/shared-types";
import { useEffect, useId, useRef, useState } from "react";
import { cx, Trace, useAutoOpen } from "./primitives";

const planStatusText: Record<PlanStatus, string> = {
  pending: "Belum",
  in_progress: "Sedang dikerjakan",
  completed: "Selesai",
};

function ItemList({ items, active }: { items: { title: string; status: PlanStatus }[]; active: boolean }) {
  return (
    <ul className="ai-items">
      {items.map((item, index) => {
        const current = item.status === "in_progress";
        const Icon = item.status === "completed" ? Check : current ? CircleDot : Circle;
        return (
          <li key={`${item.title}-${index}`} className={`is-${item.status}`}>
            <Icon size={14} aria-hidden="true" />
            <span className="visually-hidden">{planStatusText[item.status]}: </span>
            <span className={cx(current && active && "ai-shimmer")}>{item.title}</span>
          </li>
        );
      })}
    </ul>
  );
}

export function Plan({ plan, active }: { plan: PlanData; active: boolean }) {
  const [open, toggle] = useAutoOpen(active);
  const done = plan.steps.filter((step) => step.status === "completed").length;
  return (
    <section className="ai-card ai-plan" aria-label="Rencana agent">
      <Trace
        icon={<Route size={14} aria-hidden="true" />}
        title={plan.title}
        meta={`${done} dari ${plan.steps.length} selesai`}
        open={open}
        onToggle={toggle}
      >
        <ItemList items={plan.steps} active={active} />
      </Trace>
    </section>
  );
}

export function Queue({ todos, active }: { todos: Todo[]; active: boolean }) {
  const items = todos.map((todo) => ({ title: todo.content, status: todo.status }));
  const open = items.filter((item) => item.status !== "completed");
  const done = items.filter((item) => item.status === "completed");
  if (!items.length) return null;
  return (
    <section className="ai-card ai-queue" aria-label="Antrean tugas">
      {open.length > 0 && (
        <Trace
          icon={<ListTodo size={14} aria-hidden="true" />}
          title={active ? `${open.length} tugas dalam antrean` : `${open.length} tugas belum selesai`}
          defaultOpen
        >
          <ItemList items={open} active={active} />
        </Trace>
      )}
      {done.length > 0 && (
        <Trace icon={<Check size={14} aria-hidden="true" />} title={`${done.length} tugas selesai`}>
          <ItemList items={done} active={false} />
        </Trace>
      )}
    </section>
  );
}

export function Sources({ sources }: { sources: SourceLink[] }) {
  if (!sources.length) return null;
  return (
    <Trace
      className="ai-sources"
      icon={<Globe size={14} aria-hidden="true" />}
      title={`${sources.length} sumber dari web`}
    >
      <ul className="ai-source-list">
        {sources.map((source) => (
          <li key={source.url}>
            <a href={source.url} target="_blank" rel="noreferrer noopener">
              <span>{source.title}</span>
              <small>{new URL(source.url).hostname}</small>
            </a>
          </li>
        ))}
      </ul>
    </Trace>
  );
}

const tokens = (value: number) => value.toLocaleString("id-ID");
const shortTokens = (value: number) =>
  value < 1000 ? String(value) : `${(value / 1000).toLocaleString("id-ID", { maximumFractionDigits: 1 })} rb`;

/** Context window meter. Shows a percentage only when the model's window is known. */
export function Context({ usage }: { usage: ContextUsage }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  const used = usage.inputTokens + usage.outputTokens;
  const percent = usage.contextWindow ? Math.min(100, Math.round((used / usage.contextWindow) * 100)) : null;
  const approx = usage.estimated ? "sekitar " : "";
  useEffect(() => {
    if (!open) return;
    const down = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const key = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener("mousedown", down);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("mousedown", down);
      document.removeEventListener("keydown", key);
    };
  }, [open]);
  const label = percent === null ? `${approx}${shortTokens(used)} token` : `${approx}${percent}%`;
  const rows: [string, number][] = [
    ["Masukan", usage.inputTokens],
    ["Keluaran", usage.outputTokens],
    ...(usage.reasoningTokens !== undefined ? [["Termasuk penalaran", usage.reasoningTokens] as [string, number]] : []),
  ];
  return (
    <div className="ai-context" ref={root}>
      <button
        type="button"
        ref={trigger}
        className="ai-pill"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label={`Pemakaian konteks ${label}`}
        onClick={() => setOpen(!open)}
      >
        {percent !== null && (
          <svg viewBox="0 0 20 20" width="14" height="14" aria-hidden="true">
            <circle cx="10" cy="10" r="8" className="ai-ring-track" />
            <circle
              cx="10"
              cy="10"
              r="8"
              className={cx("ai-ring-fill", percent >= 80 && "is-full")}
              strokeDasharray={`${(percent / 100) * 50.27} 50.27`}
              transform="rotate(-90 10 10)"
            />
          </svg>
        )}
        {label}
      </button>
      {open && (
        <div className="ai-popover" id={id} role="group" aria-label="Rincian konteks">
          <strong>{usage.model}</strong>
          {percent !== null && usage.contextWindow && (
            <>
              <div
                className="ai-meter"
                role="meter"
                aria-label="Jendela konteks terpakai"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={percent}
              >
                <span className={cx(percent >= 80 && "is-full")} style={{ width: `${percent}%` }} />
              </div>
              <p>
                {tokens(used)} dari {tokens(usage.contextWindow)} token
                {percent >= 80 && ". Konteks hampir penuh."}
              </p>
            </>
          )}
          <dl>
            {rows.map(([name, value]) => (
              <div key={name}>
                <dt>{name}</dt>
                <dd>{tokens(value)}</dd>
              </div>
            ))}
          </dl>
          <p className="ai-note">
            {usage.estimated
              ? "Angka perkiraan dari panjang teks, karena provider tidak mengirim hitungan token."
              : "Hitungan provider untuk permintaan model terakhir."}
            {!usage.contextWindow && " Kapasitas konteks model ini tidak diketahui."}
          </p>
        </div>
      )}
    </div>
  );
}
