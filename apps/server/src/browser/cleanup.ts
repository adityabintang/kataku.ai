import { BrowserV2Adapter, isBrowserResourceMissing } from "./v2/adapter";
import { BrowserSessionStore, type BrowserSessionRow } from "./session";
import { BrowserError } from "./types";
import { sql } from "../db";
import { loadBrowserConfig } from "./config";

export class BrowserSessionCleanup {
  private readonly worker = "browser-cleanup-" + crypto.randomUUID();
  constructor(
    private readonly client: BrowserV2Adapter,
    private readonly store: BrowserSessionStore,
  ) {}
  async session(id: string) {
    const claimed = await this.store.claimCleanup(id, this.worker);
    if (!claimed) return false;
    try {
      await this.store.assertCleanup(claimed);
      const sandbox = await this.client
        .get(claimed.sandbox_id ?? `kataku-browser-${claimed.id}`)
        .catch((error) => {
          if (isBrowserResourceMissing(error)) return null;
          throw error;
        });
      if (sandbox) {
        this.assertLabels(sandbox.labels ?? {}, claimed);
        await this.store.assertCleanup(claimed);
        await this.client.delete(sandbox);
      }
      if (
        !sandbox &&
        !claimed.sandbox_id &&
        Date.now() - new Date(claimed.created_at).getTime() < 120000
      )
        throw new BrowserError(
          "browser_unavailable",
          "Waiting for an uncertain create and its search index to settle before confirming cleanup.",
        );
      await this.store.completeCleanup(claimed);
      return true;
    } catch (error) {
      await this.store.failCleanup(claimed);
      throw error;
    }
  }
  private assertLabels(labels: Record<string, string>, row: BrowserSessionRow) {
    if (
      labels.app !== "kataku" ||
      labels["kataku-purpose"] !== "browser" ||
      labels["browser-session-id"] !== row.id ||
      labels.organization !== row.organization_id ||
      labels.user !== row.user_id ||
      (row.run_id && labels.run !== row.run_id)
    )
      throw new BrowserError(
        "access_denied",
        "Sandbox labels do not match the browser cleanup owner.",
      );
  }
  async sweep() {
    await this.store.scheduleStale();
    const pending = await this.store.pendingCleanup();
    for (const row of pending) await this.session(row.id).catch(() => {});
  }
}

// Rollback must retire existing browser sessions even with provisioning off.
// Disabled installations without the optional schema or keys remain usable.
export async function sweepBrowserSessionsIfPresent() {
  if (!process.env.DAYTONA_BROWSER_V2_API_KEY?.trim() && !process.env.DAYTONA_API_KEY?.trim())
    return;
  const [schema] = await sql`SELECT to_regclass('browser_sessions') AS sessions`;
  if (!schema?.sessions) return;
  if (!loadBrowserConfig().enabled)
    await sql`UPDATE browser_sessions SET status='closing',lease_expires_at=clock_timestamp(),cleanup_retry_at=clock_timestamp()
    WHERE status IN ('provisioning','ready','failed')`;
  const [pending] = await sql`SELECT id FROM browser_sessions WHERE status<>'closed' LIMIT 1`;
  if (pending) {
    const { browserManager } = await import("./manager");
    await browserManager.sweep();
  }
}
