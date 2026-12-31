/** Publish stream bursts together instead of copying the full history for every frame. */
export function createEventBatch<T>(publish: (events: T[]) => void, delay = 50) {
  let pending: T[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  return {
    add(event: T) {
      if (disposed) return;
      pending.push(event);
      if (timer !== undefined) return;
      timer = setTimeout(() => {
        timer = undefined;
        const events = pending;
        pending = [];
        publish(events);
      }, delay);
    },
    dispose() {
      disposed = true;
      clearTimeout(timer);
      pending = [];
    },
  };
}
