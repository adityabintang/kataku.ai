/** The transcript itself: scrolling, markers, checkpoints and message versions. */
import { ArrowDown, ChevronLeft, ChevronRight, History } from "lucide-react";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { cx } from "./primitives";

/** Pixels of the previous turn left visible above a newly anchored question. */
const PEEK = 48;

/**
 * Puts each new question near the top, follows the reply while the reader is at the end,
 * and offers a way back once they have scrolled away.
 * Rows that start a turn carry `data-turn`.
 */
export function MessageScroller({
  conversation,
  anchorToken,
  busy,
  children,
}: {
  conversation: string | null;
  /** Changes when the reader sends a question. */
  anchorToken: number;
  busy: boolean;
  children: ReactNode;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const spacer = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const anchored = useRef(false);
  const pending = useRef(false);
  const lastTop = useRef(0);
  const [away, setAway] = useState(false);

  const distance = () => {
    const view = viewport.current!;
    return content.current!.offsetHeight - (view.scrollTop + view.clientHeight);
  };

  const sync = useRef(() => {});
  sync.current = () => {
    const view = viewport.current;
    const body = content.current;
    const space = spacer.current;
    if (!view || !body || !space) return;
    const turns = body.querySelectorAll<HTMLElement>("[data-turn]");
    const last = turns[turns.length - 1];
    const top = last ? last.getBoundingClientRect().top - body.getBoundingClientRect().top : 0;
    space.style.height = anchored.current && last
      ? `${Math.max(0, view.clientHeight - (body.offsetHeight - top) - PEEK)}px`
      : "0px";
    if (pending.current && last) {
      pending.current = false;
      view.scrollTop = Math.max(0, top - PEEK);
    } else if (following.current && last && distance() > 0) {
      view.scrollTop = body.offsetHeight - view.clientHeight;
    }
    lastTop.current = view.scrollTop;
    setAway(Boolean(last) && distance() > 64);
  };

  useLayoutEffect(() => {
    // A conversation opens at its latest message.
    anchored.current = false;
    pending.current = false;
    following.current = true;
    sync.current();
  }, [conversation]);

  const token = useRef(anchorToken);
  useLayoutEffect(() => {
    if (token.current === anchorToken) return;
    token.current = anchorToken;
    anchored.current = true;
    pending.current = true;
    following.current = true;
    sync.current();
  }, [anchorToken]);

  useEffect(() => {
    const observer = new ResizeObserver(() => sync.current());
    if (content.current) observer.observe(content.current);
    if (viewport.current) observer.observe(viewport.current);
    return () => observer.disconnect();
  }, []);

  return (
    <div className="ai-scroller">
      <div
        ref={viewport}
        className="messages"
        role="region"
        aria-label="Pesan"
        tabIndex={0}
        onScroll={() => {
          const view = viewport.current!;
          if (view.scrollTop < lastTop.current - 1) following.current = false;
          if (distance() <= 8) following.current = true;
          lastTop.current = view.scrollTop;
          setAway(Boolean(view.querySelector("[data-turn]")) && distance() > 64);
        }}
      >
        <div ref={content} className="ai-scroller-content" role="log" aria-busy={busy}>
          {children}
        </div>
        <div ref={spacer} className="ai-scroller-spacer" aria-hidden="true" />
      </div>
      {away && (
        <button
          type="button"
          className="ai-jump"
          onClick={() => {
            following.current = true;
            const view = viewport.current!;
            const smooth = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
            view.scrollTo({ top: content.current!.offsetHeight - view.clientHeight, behavior: smooth ? "smooth" : "auto" });
            view.focus({ preventScroll: true });
          }}
        >
          <ArrowDown size={14} aria-hidden="true" /> Ke pesan terbaru
        </button>
      )}
    </div>
  );
}

export function Marker({
  icon,
  separator = false,
  children,
  className,
}: {
  icon?: ReactNode;
  separator?: boolean;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cx("ai-marker", separator && "is-separator", className)}>
      {icon && <span aria-hidden="true">{icon}</span>}
      <span className="ai-marker-content">{children}</span>
    </div>
  );
}

export function Checkpoint({ label, disabled, onRestore }: { label: string; disabled?: boolean; onRestore: () => void }) {
  const [confirming, setConfirming] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const confirm = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (confirming) confirm.current?.focus();
  }, [confirming]);
  const cancel = () => {
    setConfirming(false);
    requestAnimationFrame(() => trigger.current?.focus());
  };
  return (
    <div className="ai-checkpoint">
      <Marker separator icon={<History size={12} />}>
        <button
          ref={trigger}
          type="button"
          className="ai-text-button"
          disabled={disabled}
          aria-expanded={confirming}
          aria-label={`Pulihkan percakapan ke titik setelah jawaban: ${label}`}
          onClick={() => setConfirming(!confirming)}
        >
          Pulihkan ke sini
        </button>
      </Marker>
      {confirming && (
        <div
          className="ai-checkpoint-confirm"
          role="group"
          aria-label="Konfirmasi pemulihan"
          onKeyDown={(event) => {
            if (event.key === "Escape") cancel();
          }}
        >
          <p>
            Percakapan mundur ke titik ini. File workspace dan aksi yang sudah dijalankan tidak
            berubah. Pesan sesudahnya tetap tersimpan.
          </p>
          <div className="ai-actions">
            <button type="button" className="ghost" onClick={cancel}>
              Batal
            </button>
            <button
              ref={confirm}
              type="button"
              onClick={() => {
                setConfirming(false);
                onRestore();
              }}
            >
              Pulihkan
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function MessageBranch({
  ids,
  index,
  disabled,
  onSelect,
}: {
  ids: string[];
  index: number;
  disabled?: boolean;
  onSelect: (id: string) => void;
}) {
  if (ids.length < 2) return null;
  return (
    <div className="ai-branch" role="group" aria-label="Versi pesan">
      <button
        type="button"
        className="ai-icon-button"
        aria-label="Versi sebelumnya"
        disabled={disabled || index <= 0}
        onClick={() => onSelect(ids[index - 1]!)}
      >
        <ChevronLeft size={14} aria-hidden="true" />
      </button>
      <span aria-live="polite">
        {index + 1} dari {ids.length}
      </span>
      <button
        type="button"
        className="ai-icon-button"
        aria-label="Versi berikutnya"
        disabled={disabled || index >= ids.length - 1}
        onClick={() => onSelect(ids[index + 1]!)}
      >
        <ChevronRight size={14} aria-hidden="true" />
      </button>
    </div>
  );
}
