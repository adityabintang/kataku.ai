import type { BrowserSandbox } from "./v2/adapter";
import { isBrowserResourceMissing } from "./v2/adapter";
import { randomBytes } from "node:crypto";
import {
  parseAction,
  parseEnvelope,
  MAX_REQUEST_BYTES,
  type ControllerLease,
} from "./controller/protocol.mjs";
import { controllerReplySchema, type ControllerReply } from "./controller-result";
import { BrowserError, type BrowserIdentity, type RenderingEngine } from "./types";

const ROOT = "/tmp/kataku-browser";
// All shell commands are constants. Uploaded JSON is the only variable payload.
const PREPARE =
  'if [ "$(id -u)" = 0 ]; then install -d -m 700 -o node -g node /tmp/kataku-browser; else install -d -m 700 /tmp/kataku-browser; fi';
const PRIVATE_BOOT =
  'if [ "$(id -u)" = 0 ]; then chown node:node /tmp/kataku-browser/boot.json; fi && chmod 600 /tmp/kataku-browser/boot.json';
const PRIVATE_REQUEST =
  'if [ "$(id -u)" = 0 ]; then chown node:node /tmp/kataku-browser/request.json; fi && chmod 600 /tmp/kataku-browser/request.json';
const START =
  'if [ "$(id -u)" = 0 ]; then exec runuser -u node -- env PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright node /opt/kataku-browser/controller/server.mjs; else exec env PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright node /opt/kataku-browser/controller/server.mjs; fi';
const REQUEST =
  'if [ "$(id -u)" = 0 ]; then exec runuser -u node -- node /opt/kataku-browser/controller/request.mjs; else exec node /opt/kataku-browser/controller/request.mjs; fi';

export interface ControllerTransportOptions {
  sandbox: BrowserSandbox;
  identity: BrowserIdentity;
  engine: RenderingEngine;
  lease: ControllerLease;
  signal: AbortSignal;
  // Must check the durable run/session fence. Required even for cleanup/readback.
  assertOwnership: () => Promise<void>;
  networkBroker?: { runDuring<T>(work: () => Promise<T>): Promise<T>; close?: () => Promise<void> };
  getLeaseExpiresAt?: () => Promise<number>;
}
export class BrowserControllerTransport {
  private readonly token = randomBytes(32).toString("hex");
  private readonly sessionId = "kataku-browser-" + crypto.randomUUID();
  private queue: Promise<unknown> = Promise.resolve();
  private started = false;
  private sessionCreated = false;
  private retired = false;
  private readonly captures = new Map<string, string>();
  private readonly options: ControllerTransportOptions;
  constructor(options: ControllerTransportOptions) {
    this.options = {
      ...options,
      identity: Object.freeze({ ...options.identity }),
      lease: Object.freeze({ ...options.lease }),
    };
    if (
      !["browser", "browser-preflight"].includes(options.sandbox.labels?.["kataku-purpose"] ?? "")
    )
      throw new BrowserError("security_gate_failed", "A dedicated browser sandbox is required.");
    parseEnvelope({
      protocol: 1,
      id: "bootstrap",
      token: this.token,
      identity: options.identity,
      lease: options.lease,
      action: { action: "close" },
    });
  }
  private async check() {
    if (this.retired) throw new BrowserError("session_expired", "Browser transport is closed.");
    if (this.options.signal.aborted) {
      this.retired = true;
      throw new BrowserError("cancelled", "Browser operation was cancelled.");
    }
    if (Date.now() >= this.options.lease.expiresAt)
      throw new BrowserError("lease_lost", "Browser controller lease has expired.");
    await this.options.assertOwnership();
  }
  private async command(command: string, timeout = 10) {
    await this.check();
    const result = await this.options.sandbox.process.executeCommand(
      command,
      "/opt/kataku-browser",
      undefined,
      timeout,
    );
    await this.check();
    if (result.exitCode !== 0)
      throw new BrowserError("browser_unavailable", "Browser controller command failed.");
    return result.result;
  }
  private async start() {
    if (this.started) return;
    await this.command(PREPARE);
    await this.check();
    await this.options.sandbox.fs.uploadFile(
      Buffer.from(
        JSON.stringify({
          protocol: 1,
          engine: this.options.engine,
          identity: this.options.identity,
          lease: this.options.lease,
          token: this.token,
          networkMode: this.options.networkBroker ? "mediated" : "closed",
        }),
      ),
      `${ROOT}/boot.json`,
      10,
    );
    await this.command(PRIVATE_BOOT);
    await this.check();
    const process = this.options.sandbox.process;
    await process.createSession(this.sessionId);
    this.sessionCreated = true;
    await process.executeSessionCommand(this.sessionId, { command: START, runAsync: true }, 10);
    for (let attempt = 0; attempt < 30; attempt++) {
      await this.check();
      const state = await process.executeCommand(
        "test -S /tmp/kataku-browser/control.sock",
        undefined,
        undefined,
        3,
      );
      if (state.exitCode === 0) {
        this.started = true;
        return;
      }
      await Bun.sleep(100);
    }
    throw new BrowserError("browser_unavailable", "Browser controller did not become ready.");
  }
  dispatch(args: unknown, commandId: string): Promise<ControllerReply> {
    const run = async () => {
      await this.check();
      const action = parseAction(args);
      const lease = {
        ...this.options.lease,
        expiresAt: (await this.options.getLeaseExpiresAt?.()) ?? this.options.lease.expiresAt,
      };
      const payload = parseEnvelope({
        protocol: 1,
        id: commandId,
        token: this.token,
        identity: this.options.identity,
        lease,
        action,
      });
      const bytes = Buffer.from(JSON.stringify(payload));
      if (bytes.length > MAX_REQUEST_BYTES)
        throw new BrowserError("invalid_input", "Browser payload is too large.");
      await this.start();
      await this.check();
      await this.options.sandbox.fs.uploadFile(bytes, `${ROOT}/request.json`, 10);
      await this.command(PRIVATE_REQUEST);
      const work = () => this.command(REQUEST, 40);
      const raw = this.options.networkBroker
        ? await this.options.networkBroker.runDuring(work)
        : await work();
      if (Buffer.byteLength(raw) > 65536)
        throw new BrowserError("render_failed", "Browser response exceeded its limit.");
      let result: ControllerReply;
      try {
        result = controllerReplySchema.parse(JSON.parse(raw));
      } catch {
        throw new BrowserError("render_failed", "Browser returned an invalid response.");
      }
      if (result.id !== commandId || (result.ok && result.activity.engine !== this.options.engine))
        throw new BrowserError(
          "session_expired",
          "Browser response does not belong to this operation.",
        );
      if (result.ok && result.capture) this.captures.set(result.capture.id, JSON.stringify(result));
      if (action.action === "close") await this.options.networkBroker?.close?.();
      return result;
    };
    const next = this.queue.then(run);
    this.queue = next.catch(() => {});
    return next;
  }
  async readCapture(reply: Extract<ControllerReply, { ok: true }>) {
    await this.check();
    // Routing may add a trusted fallback reason after the controller reply.
    // It is not part of the controller's authenticated capture attestation.
    const { fallbackReason: _, ...activity } = reply.activity as typeof reply.activity & {
      fallbackReason?: string;
    };
    const validated = controllerReplySchema.parse({ ...reply, activity });
    if (!validated.ok || !validated.capture)
      throw new BrowserError("invalid_input", "Missing controller capture.");
    if (this.captures.get(validated.capture.id) !== JSON.stringify(validated))
      throw new BrowserError(
        "access_denied",
        "Capture does not belong to this transport operation.",
      );
    const png = await this.options.sandbox.fs.downloadFile(
      `${ROOT}/captures/${validated.capture.id}.png`,
      10,
    );
    await this.check();
    if (png.length !== validated.capture.sizeBytes || png.length > 5242880)
      throw new BrowserError(
        "screenshot_failed",
        "Browser capture size does not match its metadata.",
      );
    return png;
  }
  async stop() {
    // The owning manager deletes the dedicated sandbox in its durable cleanup
    // path. This only closes the controller process session under the same fence.
    await this.options.assertOwnership();
    await this.options.networkBroker?.close?.();
    if (this.sessionCreated)
      await this.options.sandbox.process.deleteSession(this.sessionId).catch((error) => {
        if (!isBrowserResourceMissing(error)) throw error;
      });
    this.captures.clear();
    this.retired = true;
  }
}
