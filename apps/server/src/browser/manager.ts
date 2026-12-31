import { BrowserV2Adapter, isBrowserResourceMissing, type BrowserSandbox } from "./v2/adapter";
import type { RunOperationOwner } from "../agent-runtime/decisions";
import { loadBrowserConfig } from "./config";
import { BrowserSessionStore, type BrowserSessionRow } from "./session";
import { BrowserSessionCleanup } from "./cleanup";
import { BrowserControllerTransport } from "./transport";
import { BrowserNetworkBroker } from "./network-broker";
import { browserControllerFiles } from "./controller-assets";
import { parseAction } from "./controller/protocol.mjs";
import { BrowserError } from "./types";
import type { RenderingEngine } from "./types";
import type { ControllerReply } from "./controller-result";

interface Handle {
  row: BrowserSessionRow;
  owner: RunOperationOwner;
  abort: AbortController;
  signal: AbortSignal;
  transport?: BrowserControllerTransport;
  heartbeat?: ReturnType<typeof setInterval>;
}
export class BrowserManager {
  private readonly store = new BrowserSessionStore();
  private readonly handles = new Map<string, Promise<Handle>>();
  private readonly engines = new Map<string, RenderingEngine>();
  private readonly worker = "browser-controller-" + crypto.randomUUID();
  private client?: BrowserV2Adapter;
  private cleaner?: BrowserSessionCleanup;
  private manifest?: Promise<{ protocol: number; sha256: string }>;
  private key(owner: RunOperationOwner) {
    return [
      owner.organizationId,
      owner.userId,
      owner.conversationId,
      owner.id,
      owner.runtime,
      owner.leaseOwner ?? "",
      owner.leaseVersion,
    ].join(":");
  }
  private resources() {
    this.client ??= new BrowserV2Adapter();
    this.cleaner ??= new BrowserSessionCleanup(this.client, this.store);
    return { client: this.client, cleaner: this.cleaner };
  }
  private async obtain(owner: RunOperationOwner, signal: AbortSignal) {
    const key = this.key(owner);
    const existing = this.handles.get(key);
    if (existing) return existing;
    const pending = this.provision(owner, signal);
    this.handles.set(key, pending);
    try {
      return await pending;
    } catch (error) {
      this.handles.delete(key);
      throw error;
    }
  }
  private async provision(owner: RunOperationOwner, signal: AbortSignal): Promise<Handle> {
    const config = loadBrowserConfig();
    if (!config.enabled)
      throw new BrowserError("browser_disabled", "Browser rendering is disabled.");
    const engine =
      this.engines.get(this.key(owner)) ??
      ((await this.store.usedFallback(owner)) ? "chromium" : "blood");
    if (engine === "chromium" && !config.fallbackEnabled)
      throw new BrowserError("browser_unavailable", "Chromium fallback is disabled.");
    this.engines.set(this.key(owner), engine);
    if (signal.aborted) throw new BrowserError("cancelled", "Browser operation was cancelled.");
    const { client, cleaner } = this.resources();
    const old = await this.store.retirePrevious(owner);
    for (const row of old) await cleaner.session(row.id);
    const row = await this.store.reserve(owner, this.worker, engine);
    const abort = new AbortController();
    const handle: Handle = { row, owner, abort, signal: AbortSignal.any([signal, abort.signal]) };
    const assertOwned = async () => {
      if (handle.signal.aborted)
        throw new BrowserError("cancelled", "Browser session was cancelled.");
      handle.row = await this.store.assertOwned(owner, handle.row);
    };
    let renewing = false;
    handle.heartbeat = setInterval(() => {
      if (renewing) return;
      renewing = true;
      void assertOwned()
        .catch(() => abort.abort())
        .finally(() => {
          renewing = false;
        });
    }, 10000);
    handle.heartbeat.unref();
    let sandbox: BrowserSandbox | undefined;
    try {
      await assertOwned();
      const name = `kataku-browser-${row.id}`;
      try {
        sandbox = await client.create({
          name,
          snapshot: engine === "blood" ? config.lightSnapshot : config.fullSnapshot,
          engine,
          signal: handle.signal,
          labels: {
            app: "kataku",
            "kataku-purpose": "browser",
            "browser-session-id": row.id,
            organization: owner.organizationId,
            user: owner.userId,
            conversation: owner.conversationId,
            run: owner.id,
          },
        });
      } catch (error) {
        sandbox = await client.get(name).catch((lookupError) => {
          if (isBrowserResourceMissing(lookupError)) return undefined;
          throw lookupError;
        });
        throw error;
      }
      handle.row = await this.store.attach(owner, handle.row, sandbox.id);
      this.manifest ??= browserControllerFiles().then((value) => value.manifest);
      const expected = await this.manifest;
      const observed = JSON.parse(
        (
          await sandbox.fs.downloadFile("/opt/kataku-browser/controller/manifest.json", 10)
        ).toString("utf8"),
      );
      if (observed.protocol !== expected.protocol || observed.sha256 !== expected.sha256)
        throw new BrowserError(
          "security_gate_failed",
          "Browser snapshot does not match the verified controller source.",
        );
      const broker = new BrowserNetworkBroker({
        sandbox,
        signal: handle.signal,
        assertOwnership: assertOwned,
      });
      handle.transport = new BrowserControllerTransport({
        sandbox,
        engine,
        signal: handle.signal,
        identity: {
          organizationId: owner.organizationId,
          userId: owner.userId,
          conversationId: owner.conversationId,
          runId: owner.id,
        },
        // The controller bootstrap lifetime is an upper bound. Every request
        // carries the current, shorter PostgreSQL session lease expiry.
        lease: {
          owner: row.lease_owner,
          version: Number(row.lease_version),
          expiresAt: Date.now() + 24 * 60 * 60 * 1000,
        },
        getLeaseExpiresAt: async () => {
          await assertOwned();
          return new Date(handle.row.lease_expires_at).getTime();
        },
        assertOwnership: assertOwned,
        networkBroker: broker,
      });
      signal.addEventListener(
        "abort",
        () => {
          void this.close(owner).catch(() => {});
        },
        { once: true },
      );
      return handle;
    } catch (error) {
      clearInterval(handle.heartbeat);
      abort.abort();
      if (sandbox) await this.store.recordLateResource(row, sandbox.id);
      else await this.store.closeOwned(owner, row);
      await cleaner.session(row.id).catch(() => {});
      if (error instanceof BrowserError) throw error;
      const status =
        (error as { status?: number; statusCode?: number }).status ??
        (error as { statusCode?: number }).statusCode;
      if (status === 401 || status === 403)
        throw new BrowserError("access_denied", "Browser provider access is not authorized.");
      if (status === 429)
        throw new BrowserError("rate_limited", "Browser provider capacity is rate limited.");
      if (status === 400)
        throw new BrowserError("invalid_config", "Browser provider configuration was rejected.");
      throw new BrowserError(
        "browser_unavailable",
        "Browser provisioning failed safely. Retry later or choose another source.",
      );
    }
  }
  async dispatch(
    owner: RunOperationOwner,
    args: unknown,
    commandId: string,
    signal: AbortSignal,
  ): Promise<ControllerReply> {
    const action = parseAction(args);
    if (action.action === "close") {
      const pending = this.handles.get(this.key(owner));
      if (pending) await this.close(owner);
      return {
        protocol: 1,
        id: commandId,
        ok: true,
        activity: { engine: "blood", action: "close", durationMs: 0 },
      };
    }
    const handle = await this.obtain(owner, signal);
    handle.row = await this.store.assertOwned(owner, handle.row, true);
    try {
      const result = await handle.transport!.dispatch(action, commandId);
      if (!result.ok && process.env.BROWSER_LOCAL_DIAGNOSTICS === "true" && handle.row.sandbox_id) {
        const diagnosticSandbox = await this.resources().client.get(handle.row.sandbox_id);
        const diagnostic = await diagnosticSandbox.fs
          .downloadFile("/tmp/kataku-browser/captures/last-error.json")
          .catch(() => undefined);
        if (diagnostic) console.error(diagnostic.toString("utf8").slice(0, 600));
      }
      if (result.ok && result.page) await this.store.saveUrl(owner, handle.row, result.page.url);
      if (
        !result.ok &&
        ["lease_lost", "security_gate_failed", "cancelled", "session_expired"].includes(
          result.error.code,
        )
      )
        await this.close(owner);
      return result;
    } catch (error) {
      await this.close(owner).catch(() => {});
      throw error;
    }
  }
  async readCapture(owner: RunOperationOwner, reply: Extract<ControllerReply, { ok: true }>) {
    const pending = this.handles.get(this.key(owner));
    if (!pending) throw new BrowserError("session_expired", "Screenshot session has expired.");
    const handle = await pending;
    handle.row = await this.store.assertOwned(owner, handle.row);
    return handle.transport!.readCapture(reply);
  }
  async captureSession(owner: RunOperationOwner) {
    const pending = this.handles.get(this.key(owner));
    if (!pending) throw new BrowserError("session_expired", "Screenshot session has expired.");
    const handle = await pending;
    handle.row = await this.store.assertOwned(owner, handle.row);
    return handle.row.id;
  }
  async close(owner: RunOperationOwner) {
    const key = this.key(owner),
      pending = this.handles.get(key);
    this.handles.delete(key);
    if (!pending) return;
    const handle = await pending.catch(() => undefined);
    if (!handle) return;
    clearInterval(handle.heartbeat);
    handle.abort.abort();
    await this.store.closeOwned(owner, handle.row);
    await this.resources().cleaner.session(handle.row.id);
  }
  async useFallback(owner: RunOperationOwner) {
    const config = loadBrowserConfig();
    if (!config.enabled || !config.fallbackEnabled)
      throw new BrowserError("browser_unavailable", "Chromium fallback is disabled.");
    if (await this.store.usedFallback(owner))
      throw new BrowserError(
        "browser_unavailable",
        "Chromium fallback was already used for this run.",
      );
    await this.close(owner);
    this.engines.set(this.key(owner), "chromium");
  }
  forget(owner: RunOperationOwner) {
    this.engines.delete(this.key(owner));
  }
  activeEngine(owner: RunOperationOwner): RenderingEngine | undefined {
    return this.handles.has(this.key(owner))
      ? (this.engines.get(this.key(owner)) ?? "blood")
      : undefined;
  }
  async sweep() {
    await this.resources().cleaner.sweep();
  }
}
export const browserManager = new BrowserManager();
