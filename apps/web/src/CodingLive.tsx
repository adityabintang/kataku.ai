import { useEffect, useState } from "react";
import { api } from "./api";
import { FileTree } from "./chat/outputs";
import { mergeChanges } from "./chat/run-view";
import { createEventBatch } from "./live-event-batch";

export type Change = {
  path: string;
  action: string;
  added: number;
  removed: number;
  patch: string;
};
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

function eventSequence(id: string): bigint | null {
  if (!/^\d+$/.test(id)) return null;
  try {
    return BigInt(id);
  } catch {
    return null;
  }
}

export function currentLiveAnswer(events: LiveEvent[]) {
  let start = events.length - 1;
  while (start >= 0 && events[start].kind !== "model.waiting") start--;
  if (start < 0) return null;
  const runId = events[start].runId;
  let text = "";
  for (const event of events.slice(start + 1)) {
    if (event.runId !== runId) continue;
    if (event.kind === "answer.delta") text += event.payload.text ?? "";
    if (event.kind === "tool.started") return null;
    if (event.kind === "run.resumed") return null;
    // Once a run ends, its stored message replaces the draft.
    if (event.kind.startsWith("run."))
      return event.payload.messageId ? { runId, text, messageId: event.payload.messageId } : null;
  }
  return { runId, text, messageId: undefined };
}
const EMPTY_EVENTS: LiveEvent[] = [];

export function useLive(id: string | null, org: string) {
  const [state, set] = useState<{ id: string; org: string; events: LiveEvent[] }>({
    id: "",
    org: "",
    events: [],
  });
  useEffect(() => {
    if (!id || !org) return;
    const controller = new AbortController();
    const signal = controller.signal;
    let cursor = "0";
    set({ id, org, events: [] });
    const batch = createEventBatch<LiveEvent>((events) => {
      if (signal.aborted) return;
      set((prev) => prev.id === id && prev.org === org
        ? { ...prev, events: [...prev.events, ...events] } : prev);
    });
    const add = (event: LiveEvent) => {
      const sequence = eventSequence(event.id);
      const current = eventSequence(cursor);
      // Ignore malformed/untrusted event IDs instead of letting one SSE frame
      // abort the stream loop or move the cursor backwards.
      if (signal.aborted || sequence === null || current === null || sequence <= current) return;
      cursor = event.id;
      batch.add(event);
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
          // Auth/tenant failures are terminal for this subscription. Retrying
          // them as a network outage would create an endless reconnect/poll loop.
          if (res.status === 401 || res.status === 403) return;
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
          const poll = await fetch(base + cursor + "&poll=1", {
            credentials: "include",
            signal,
            headers: { "X-Organization-Id": org },
          }).catch(() => null);
          if (!poll || poll.status === 401 || poll.status === 403) return;
          if (poll.ok) {
            const response = (await poll.json().catch(() => null)) as {
              events?: LiveEvent[];
            } | null;
            response?.events?.forEach(add);
          }
          await new Promise((resolve) => setTimeout(resolve, 1200));
        }
      }
    }
    void connect();
    return () => { batch.dispose(); controller.abort(); };
  }, [id, org]);
  return state.id === id && state.org === org ? state.events : EMPTY_EVENTS;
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
    api<{ diffs: { changes: Change[] }[] }>(
      "/api/shell-approvals/" +
        id +
        "/diff?state=" +
        status +
        "&version=" +
        (version ?? "") +
        "&retry=" +
        retry,
    )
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
  return (
    <FileTree
      changes={changes}
      defaultSelected={status === "pending" ? changes[0]?.path : undefined}
    />
  );
}

export function ChangeList({ events }: { events: LiveEvent[] }) {
  const files = mergeChanges(
    events.filter((e) => e.kind === "diff.applied").flatMap((e) => e.payload.changes ?? []),
  );
  return files.length ? (
    <div className="live-changes">
      <FileTree changes={files} />
    </div>
  ) : (
    <p className="coding-project-notice">Belum ada perubahan tersimpan.</p>
  );
}
