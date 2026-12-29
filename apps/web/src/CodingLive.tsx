import { useEffect, useRef, useState } from "react";
import { api } from "./api";

type Change = { path: string; action: string; added: number; removed: number; patch: string };
export type LiveEvent = {
  id: string;
  runId: string | null;
  kind: string;
  payload: {
    task?: string;
    text?: string;
    changes?: Change[];
    approval?: string;
    exitCode?: number;
    message?: string;
    messageId?: string;
    revision?: number;
  };
};

export function currentLiveAnswer(events: LiveEvent[]) {
  let start = events.length - 1;
  while (start >= 0 && events[start].kind !== "model.waiting") start--;
  if (start < 0) return null;
  const runId = events[start].runId;
  let text = "";
  for (const event of events.slice(start + 1)) {
    if (event.runId !== runId) continue;
    if (event.kind === "answer.delta") text += event.payload.text ?? "";
    if (event.kind === "tool.started" || event.kind === "run.failed" || event.kind === "run.cancelled" || event.kind === "run.waiting") return null;
    if (event.kind === "run.completed") return { runId, text, messageId: event.payload.messageId };
  }
  return { runId, text, messageId: undefined };
}
export function useLive(id: string | null, org: string) {
  const [state, set] = useState<{ id: string; events: LiveEvent[] }>({ id: "", events: [] });
  useEffect(() => {
    if (!id || !org) return;
    const controller = new AbortController();
    const signal = controller.signal;
    let cursor = "0";
    set({ id, events: [] });
    const add = (event: LiveEvent) => {
      if (signal.aborted || !event.id || BigInt(event.id) <= BigInt(cursor)) return;
      cursor = event.id;
      set((prev) => ({ id, events: [...prev.events, event] }));
    };
    async function connect() {
      const base = "/api/conversations/" + id + "/coding-stream?after=";
      while (!signal.aborted) {
        try {
          const res = await fetch(base + cursor, {
            credentials: "include",
            headers: { "X-Organization-Id": org },
            signal,
          });
          if (!res.ok || !res.body) throw Error();
          const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
          let buffer = "";
          while (!signal.aborted) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += value;
            const lines = buffer.split("\n");
            buffer = lines.pop() ?? "";
            for (const line of lines) if (line.startsWith("data:")) add(JSON.parse(line.slice(5)));
          }
        } catch {
          if (signal.aborted) return;
          const response = await api<{ events: LiveEvent[] }>(base + cursor + "&poll=1", {
            signal,
          }).catch(() => null);
          response?.events.forEach(add);
          await new Promise((resolve) => setTimeout(resolve, 1200));
        }
      }
    }
    void connect();
    return () => controller.abort();
  }, [id, org]);
  return state.id === id ? state.events : [];
}

export function Diff({ changes, open = false }: { changes: Change[]; open?: boolean }) {
  return (
    <>
      {changes.map((file, i) => (
        <details className="live-diff" key={file.path + i} open={open}>
          <summary>
            <span>
              {file.action} {file.path}
            </span>{" "}
            <b>+{file.added}</b> <em>−{file.removed}</em>
          </summary>
          <pre>
            {file.patch
              ? file.patch.split("\n").map((line, n) => (
                  <span
                    key={n}
                    className={
                      line.startsWith("+") ? "insert" : line.startsWith("-") ? "remove" : ""
                    }
                  >
                    {line}
                    {"\n"}
                  </span>
                ))
              : "Tidak ada baris yang berubah."}
          </pre>
        </details>
      ))}
    </>
  );
}

export function ApprovalDiff({
  id,
  status,
  version,
}: {
  id: string;
  status: string;
  version?: string;
}) {
  const [changes, set] = useState<Change[] | null>(null);
  const [retry, refresh] = useState(0);
  useEffect(() => {
    set(null);
    let active = true;
    api<{ diffs: { changes: Change[] }[] }>("/api/shell-approvals/" + id + "/diff?state="+status+"&version="+(version??"")+"&retry="+retry)
      .then((r) => {
        if (active) set(r.diffs[0]?.changes ?? []);
      })
      .catch(() => {
        if (active) set([]);
      });
    return () => {
      active = false;
    };
  }, [id, status, version, retry]);
  if (!changes) return <p role="status">Memuat perubahan…</p>;
  if (!changes.length)
    return (
      <p>
        Diff belum tersedia.{" "}
        <button className="ghost small" onClick={() => refresh((v) => v + 1)}>
          Muat ulang
        </button>
      </p>
    );
  return <Diff changes={changes} open={status === "pending"} />;
}

export function ChangeList({ events }: { events: LiveEvent[] }) {
  const files = events
    .filter((e) => e.kind === "diff.applied")
    .flatMap((e) => e.payload.changes ?? []);
  return files.length ? (
    <div className="live-changes">
      <p>
        {new Set(files.map((f) => f.path)).size} file · {files.length} perubahan
      </p>
      <Diff changes={files} />
    </div>
  ) : (
    <p className="coding-project-notice">Belum ada perubahan tersimpan.</p>
  );
}

export function TerminalLog({ events, stop }: { events: LiveEvent[]; stop?: () => void }) {
  const ref = useRef<HTMLPreElement>(null);
  const follow = useRef(true);
  const [expanded, toggle] = useState(false);
  const [copied, copy] = useState("");
  const rows = events.filter((e) => e.kind.startsWith("log.") || e.kind === "command.exit");
  useEffect(() => {
    const el = ref.current;
    if (el && follow.current) el.scrollTop = el.scrollHeight;
  });
  if (!rows.length) return null;
  return (
    <section className="live-console">
      <div>
        <strong>Terminal</strong>
        <button
          className="ghost small"
          onClick={() =>
            navigator.clipboard.writeText(ref.current?.textContent ?? "").then(
              () => copy("Tersalin"),
              () => copy("Gagal menyalin"),
            )
          }
        >
          {copied || "Salin"}
        </button>
        <button className="ghost small" aria-expanded={expanded} onClick={() => toggle(!expanded)}>
          {expanded ? "Ringkas" : "Perluas"}
        </button>
        {stop && (
          <button className="ghost small" onClick={stop}>
            Hentikan
          </button>
        )}
      </div>
      <pre
        tabIndex={0}
        ref={ref}
        className={expanded ? "expanded" : ""}
        onScroll={(e) => {
          const el = e.currentTarget;
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
        }}
      >
        {rows.map(({ id, kind, payload }) => (
          <span key={id} className={kind === "log.stderr" || payload.exitCode ? "stderr" : ""}>
            {payload.text ?? "Kode keluar " + payload.exitCode + "\n"}
          </span>
        ))}
      </pre>
    </section>
  );
}
