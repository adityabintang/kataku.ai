import {
  NotFoundError,
  FileNotFoundError,
  ProcessNotFoundError,
  SandboxCreateConnectionError,
  SandboxCreateRequestTimeoutError,
  ConnectionError,
  RequestTimeoutError,
  type CreateSandboxOptions,
  type Sandbox,
} from "@daytona/sdk-v2/v2";
import type { ProcessHandle } from "@daytona/sdk-v2/v2";
import { createBrowserV2Client } from "./client";
import { BrowserError } from "../types";

// Narrow browser boundary: the legacy Coding Agent never imports this adapter.
// Names match the existing controller transport; every implementation below is
// explicitly translated to SDK 2.x rather than sending v0 payloads to v2.
export interface BrowserSandbox {
  id: string;
  labels?: Record<string, string>;
  fs: {
    uploadFile(bytes: Buffer, path: string, timeout?: number): Promise<unknown>;
    downloadFile(path: string, timeout?: number): Promise<Buffer>;
    listFiles(path: string): Promise<Array<{ name: string; size: number }>>;
    moveFiles(source: string, destination: string): Promise<unknown>;
  };
  process: {
    executeCommand(
      command: string,
      cwd?: string,
      env?: Record<string, string>,
      timeout?: number,
    ): Promise<{ exitCode: number; result: string; stderr?: string }>;
    createSession(id: string): Promise<unknown>;
    executeSessionCommand(
      id: string,
      options: { command: string; runAsync: boolean },
      timeout?: number,
    ): Promise<unknown>;
    deleteSession(id: string): Promise<unknown>;
  };
}
export function isBrowserResourceMissing(error: unknown) {
  return (
    error instanceof NotFoundError ||
    error instanceof FileNotFoundError ||
    error instanceof ProcessNotFoundError
  );
}
export class BrowserV2Adapter {
  private readonly connection = createBrowserV2Client();
  private readonly handles = new WeakMap<BrowserSandbox, Sandbox>();
  private wrap(sandbox: Sandbox): BrowserSandbox {
    const sessions = new Map<string, ProcessHandle | undefined>();
    const wrapped: BrowserSandbox = {
      id: sandbox.id,
      labels: { ...sandbox.labels },
      fs: {
        uploadFile: async (bytes, path) => sandbox.fs.writeBytes(path, bytes, { atomic: true }),
        downloadFile: async (path) =>
          Buffer.from(await sandbox.fs.readBytes(path, { maxResponseBytes: 7 * 1024 * 1024 })),
        listFiles: async (path) => {
          const page = await sandbox.fs.list(path, { depth: 1 });
          if (page.nextCursor)
            throw new BrowserError(
              "security_gate_failed",
              "Browser file listing exceeded its limit.",
            );
          return [...page.items];
        },
        moveFiles: async (source, destination) => sandbox.fs.move(source, destination),
      },
      process: {
        executeCommand: async (command, cwd, env, timeout = 10) => {
          const result = await sandbox.exec(
            { argv: ["/bin/sh", "-c", command] },
            {
              cwd,
              env,
              user: "node",
              executionTimeoutSeconds: timeout,
              timeoutSeconds: timeout + 5,
            },
          );
          return { exitCode: result.exitCode ?? 1, result: result.stdout, stderr: result.stderr };
        },
        createSession: async (id) => {
          if (sessions.has(id))
            throw new BrowserError("session_expired", "Controller process already exists.");
          sessions.set(id, undefined);
        },
        executeSessionCommand: async (id, { command, runAsync }) => {
          if (!sessions.has(id) || sessions.get(id) || !runAsync)
            throw new BrowserError("session_expired", "Invalid controller process state.");
          sessions.set(
            id,
            await sandbox.process.start(
              { argv: ["/bin/sh", "-c", command] },
              { cwd: "/opt/kataku-browser", user: "node", executionTimeoutSeconds: 3600 },
            ),
          );
        },
        deleteSession: async (id) => {
          const process = sessions.get(id);
          if (process) await process.kill();
          sessions.delete(id);
        },
      },
    };
    this.handles.set(wrapped, sandbox);
    return wrapped;
  }
  async create(options: {
    name: string;
    snapshot: string;
    labels: Record<string, string>;
    engine?: "blood" | "chromium";
    signal?: AbortSignal;
  }) {
    if (options.signal?.aborted)
      throw new BrowserError("cancelled", "Browser provisioning was cancelled.");
    const createOptions: CreateSandboxOptions = {
      name: options.name,
      idempotencyKey: options.name,
      labels: options.labels,
      user: "node",
      persistent: false,
      networkPolicy: { blockAll: true, allowDomains: [], allowCidrs: [], passthroughDomains: [] },
      // SDK v2 counts physical cores (one core = two vCPUs).
      resources:
        options.engine === "chromium"
          ? { cpu: 1, cpuMax: 1, memoryMib: 4096, memoryMaxMib: 4096, diskMib: 5120 }
          : { cpu: 0.5, cpuMax: 0.5, memoryMib: 2048, memoryMaxMib: 2048, diskMib: 3072 },
      lifecyclePolicy: {
        timeoutSeconds: 3600,
        onTimeout: "delete",
        idleExpirySeconds: 300,
        onIdleTimeout: "delete",
        wakeOnRequest: false,
      },
      createTimeoutSeconds: 90,
      waitSeconds: 45,
    };
    let sandbox: Sandbox;
    try {
      sandbox = await this.connection.client.create(options.snapshot, createOptions);
    } catch (error) {
      if (options.signal?.aborted)
        throw new BrowserError("cancelled", "Browser provisioning was cancelled.");
      if (
        !(
          error instanceof SandboxCreateConnectionError ||
          error instanceof SandboxCreateRequestTimeoutError ||
          error instanceof ConnectionError ||
          error instanceof RequestTimeoutError
        )
      )
        throw error;
      // One retry, same request and idempotency key: recover an accepted create
      // rather than allocating a second sandbox after an observation failure.
      sandbox = await this.connection.client.create(options.snapshot, createOptions);
    }
    try {
      if (options.signal?.aborted)
        throw new BrowserError("cancelled", "Browser provisioning was cancelled.");
      // Capture its ID before any readiness/policy observation can fail. The
      // caller can also recover this named create to perform durable cleanup.
      const deadline = Date.now() + 100_000;
      do {
        if (options.signal?.aborted)
          throw new BrowserError("cancelled", "Browser provisioning was cancelled.");
        await sandbox.refreshData();
        if (sandbox.state === "started") break;
        if (["error", "destroyed", "destroying"].includes(sandbox.state)) break;
        await Bun.sleep(1000);
      } while (Date.now() < deadline);
      if (sandbox.state !== "started")
        throw new BrowserError("browser_unavailable", "Browser sandbox did not become ready.");
      let policy = await sandbox.getNetworkPolicy();
      const policyDeadline = Date.now() + 20000;
      while (policy.status !== "applied" && Date.now() < policyDeadline) {
        if (options.signal?.aborted)
          throw new BrowserError("cancelled", "Browser provisioning was cancelled.");
        await Bun.sleep(500);
        policy = await sandbox.getNetworkPolicy();
      }
      if (options.signal?.aborted)
        throw new BrowserError("cancelled", "Browser provisioning was cancelled.");
      if (
        policy.status !== "applied" ||
        !policy.applied?.blockAll ||
        policy.appliedRevision !== policy.desiredRevision ||
        policy.applied.allowDomains?.length ||
        policy.applied.allowCidrs.length
      )
        throw new BrowserError(
          "security_gate_failed",
          "Browser network deny policy is not confirmed applied.",
        );
      return this.wrap(sandbox);
    } catch (error) {
      // Preserve a cleanup handle even when the post-create gate fails.
      try {
        await this.delete(this.wrap(sandbox));
      } catch {
        throw new BrowserError(
          "browser_unavailable",
          `Browser provisioning failed; cleanup is pending for ${sandbox.id}.`,
        );
      }
      throw error;
    }
  }
  async get(id: string) {
    if (!id.startsWith("sbx_")) {
      const matches = await this.connection.client.findByName(id);
      if (matches.length !== 1) {
        if (!matches.length) throw new NotFoundError("Browser sandbox not found.");
        throw new BrowserError("access_denied", "Browser sandbox name is ambiguous.");
      }
      id = matches[0]!.id;
    }
    const sandbox = await this.connection.client.get(id);
    await sandbox.refreshData();
    return this.wrap(sandbox);
  }
  async delete(sandbox: BrowserSandbox) {
    const native = this.handles.get(sandbox);
    if (!native) throw new BrowserError("access_denied", "Unknown browser sandbox handle.");
    await this.connection.client.delete(native, { timeoutSeconds: 45 });
    // A timeout may return before deletion completes. Confirm terminal state
    // before considering the durable cleanup complete.
    try {
      await native.refreshData();
      if (native.state !== "destroyed")
        throw new BrowserError("browser_unavailable", "Browser deletion is still pending.");
    } catch (error) {
      if (!isBrowserResourceMissing(error)) throw error;
    }
  }
  close() {
    return this.connection.close();
  }
}
