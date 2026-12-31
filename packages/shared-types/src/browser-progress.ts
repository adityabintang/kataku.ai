import type { BrowserActivity, Plan, RunEvent, Todo } from "./index";

// Only reconcile recognizable browser steps. A terminal run may still have
// unfinished work, and a repeated action must not finish a different task.
function matches(label: string, activity: BrowserActivity, output?: string) {
  const text = label.trim().toLowerCase();
  const url = activity.url;
  if (!url) return false;
  const target = label.match(/https?:\/\/[^\s)`]+/i)?.[0];
  if (target && target !== url) return false;
  const page = text.match(/\b(?:page|halaman)\s+(kedua|\d+)\b/)?.[1];
  if (page) {
    const number = page === "kedua" ? "2" : page;
    if (!new RegExp(`(?:/page/|[?&]page=)${number}(?:[/?&#]|$)`).test(url)) return false;
  }
  if (/^(?:(?:ambil|take|capture|simpan|buat)\s+)?(?:screenshot|tangkapan layar)\b/.test(text) ||
      /^catat url sumber dan screenshot\b/.test(text))
    return activity.action === "screenshot" && !!activity.screenshotId &&
      !/\b(?:upload|kirim|send|unduh|download|full.?page|bandingkan|compare)\b/.test(text);
  if (/^(?:buka|open|kunjungi|visit)\b/.test(text))
    return activity.action === "open_url" && !/\b(?:dan|and|lalu|then)\b/.test(text);
  if (/^(?:klik|click|ikuti|follow)\b/.test(text))
    return activity.action === "click" && !/\b(?:dan|and|lalu|then)\b/.test(text);
  if (/^(?:scroll|gulir|gulirkan)\b/.test(text))
    return activity.action === "scroll" && !!output?.startsWith("Halaman:") &&
      !/\b(?:simpan|kirim|buat|save|send|create)\b/.test(text);
  if (/^(?:ekstrak|extract|baca|read)\b/.test(text))
    return activity.action === "extract_text" && !!output?.startsWith("Halaman:");
  return false;
}

export function browserProgress(events: RunEvent[], plan?: Plan, todos?: Todo[]) {
  const actions = events.filter((e) => e.type === "browser_activity" && e.browserActivity && e.toolCallId);
  if (!actions.length || (!plan && !todos)) return { plan, todos };
  const finished = new Map(events.filter((e) => e.type === "tool_finished" && e.toolName === "computer_use")
    .map((e) => [e.toolCallId, e]));
  const evidence = actions.sort((a, b) => a.at.localeCompare(b.at))
    .filter((e) => finished.get(e.toolCallId)?.status === "done");
  function reconcile<T extends { status: Todo["status"] }>(items: T[], label: (item: T) => string) {
    let next = 0;
    let changed = false;
    const updated = items.map((item) => {
      const index = evidence.findIndex((event, i) => i >= next &&
        matches(label(item), event.browserActivity!, finished.get(event.toolCallId)?.output));
      if (index < 0) return item;
      next = index + 1;
      if (item.status === "completed") return item;
      changed = true;
      return { ...item, status: "completed" as const };
    });
    return changed ? updated : items;
  }
  const steps = plan && reconcile(plan.steps, (step) => step.title);
  return {
    plan: plan && steps && steps !== plan.steps ? { ...plan, steps } : plan,
    todos: todos && reconcile(todos, (todo) => todo.content),
  };
}
