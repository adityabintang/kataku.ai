import type { AgentInputItem, Session } from "@openai/agents";
import { RunRecoveryPause } from "../decisions";

export interface SessionHistorySnapshot {
  version: number;
  items: AgentInputItem[];
}

/** PostgreSQL/checkpoint ownership is supplied by Kataku, never by the SDK. */
export interface SessionHistoryStore {
  read(): Promise<SessionHistorySnapshot>;
  compareAndSet(expectedVersion: number, items: AgentInputItem[]): Promise<boolean>;
}

export class SessionOwnershipError extends RunRecoveryPause {
  constructor() {
    super("lease_lost", "Session history changed or the worker lease was lost");
  }
}

/** No history cache: every mutation checks the storage version/lease before saving. */
export class KatakuSession implements Session {
  constructor(
    private readonly id: string,
    private readonly store: SessionHistoryStore,
  ) {}

  async getSessionId() {
    return this.id;
  }

  async getItems(limit?: number) {
    const { items } = await this.store.read();
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 0))
      throw new Error("Session history limit must be a non-negative integer");
    return structuredClone(limit === undefined ? items : limit === 0 ? [] : items.slice(-limit));
  }

  private async mutate(update: (items: AgentInputItem[]) => AgentInputItem[]) {
    const current = await this.store.read();
    const next = update(structuredClone(current.items));
    if (!(await this.store.compareAndSet(current.version, next))) throw new SessionOwnershipError();
  }

  async addItems(items: AgentInputItem[]) {
    if (items.length) await this.mutate((current) => [...current, ...structuredClone(items)]);
  }

  async popItem() {
    let popped: AgentInputItem | undefined;
    await this.mutate((items) => {
      popped = items.pop();
      return items;
    });
    return popped;
  }

  async clearSession() {
    await this.mutate(() => []);
  }

  async replaceHistoryWithCompaction(items: AgentInputItem[]) {
    await this.mutate(() => structuredClone(items));
  }
}

/** Ephemeral runs and deterministic tests; persistent callers must provide their checkpoint store. */
export function inMemoryHistoryStore(initialItems: AgentInputItem[] = []): SessionHistoryStore {
  let state: SessionHistorySnapshot = { version: 0, items: structuredClone(initialItems) };
  return {
    async read() {
      return structuredClone(state);
    },
    async compareAndSet(version, items) {
      if (version !== state.version) return false;
      state = { version: version + 1, items: structuredClone(items) };
      return true;
    },
  };
}

/** Keep the chosen recovery boundary as this attempt's append base while still fencing every write. */
export function sessionStoreForAttempt(
  store: SessionHistoryStore,
  initialItems: AgentInputItem[],
): SessionHistoryStore {
  let items = structuredClone(initialItems);
  return {
    async read() {
      const snapshot = await store.read();
      return { version: snapshot.version, items: structuredClone(items) };
    },
    async compareAndSet(version, next) {
      if (!(await store.compareAndSet(version, next))) return false;
      items = structuredClone(next);
      return true;
    },
  };
}
