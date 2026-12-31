import { isBrowserResourceMissing, type BrowserSandbox } from "./v2/adapter";
import { z } from "zod";
import { BrowserError, sanitizeBrowserUrl } from "./types";
import { assertReadOnlyBrowserNavigation } from "./security";
import { readPublicBrowserHttp } from "./http-transport";

const requestSchema = z
  .object({
    protocol: z.literal(1),
    id: z.uuid(),
    url: z.string().max(4096),
    method: z.enum(["GET", "HEAD"]),
    headers: z
      .record(z.string().max(128), z.string().max(8192))
      .refine((value) => Object.keys(value).length <= 40),
  })
  .strict();
const ROOT = "/tmp/kataku-browser/network";
// The existing backend HTTP boundary accepts only bounded, validated read-only
// resources. Daytona's organization firewall remains unchanged. No model code,
// arbitrary sockets, website uploads or credentials are accepted by this bridge.
export class BrowserNetworkBroker {
  private readonly stop = new AbortController();
  private background?: Promise<void>;
  private failure?: unknown;
  private foreground = 0;
  private readonly completed = new Set<string>();
  private transferredBytes = 0;
  private requests = 0;
  private budgetExhausted = false;
  constructor(
    private readonly options: {
      sandbox: BrowserSandbox;
      signal: AbortSignal;
      assertOwnership: () => Promise<void>;
    },
  ) {}
  private async check() {
    if (this.options.signal.aborted)
      throw new BrowserError("cancelled", "Browser networking was cancelled.");
    await this.options.assertOwnership();
  }
  private async handle(filename: string, signal: AbortSignal) {
    await this.check();
    const content = await this.options.sandbox.fs.downloadFile(`${ROOT}/${filename}`, 10);
    if (content.length > 16384)
      throw new BrowserError("security_gate_failed", "Invalid page request size.");
    const parsed = requestSchema.safeParse(JSON.parse(content.toString("utf8")));
    if (!parsed.success || filename !== `${parsed.data.id}.request.json`)
      throw new BrowserError("security_gate_failed", "Invalid page request.");
    const request = parsed.data;
    let result: Record<string, unknown>;
    try {
      if (this.budgetExhausted || ++this.requests > 160)
        throw new BrowserError("browser_unavailable", "Browser resource budget exceeded.");
      const url = assertReadOnlyBrowserNavigation(request.url).href;
      const response = await readPublicBrowserHttp(url, {
        signal,
        method: request.method,
        headers: request.headers,
        maxBytes: 5242880,
        authorize: async () => {
          await this.check();
        },
      });
      this.transferredBytes += response.body.length;
      if (this.transferredBytes > 20 * 1024 * 1024) {
        this.budgetExhausted = true;
        throw new BrowserError("browser_unavailable", "Browser resource byte budget exceeded.");
      }
      result = {
        ok: true,
        status: response.status,
        headers: response.headers,
        bodyBase64: response.body.toString("base64"),
        sizeBytes: response.body.length,
      };
    } catch (error) {
      if (process.env.BROWSER_LOCAL_DIAGNOSTICS === "true") {
        let url = "[blocked URL]";
        try {
          url = sanitizeBrowserUrl(request.url);
        } catch {}
        console.error(
          JSON.stringify({
            resourceDenied: url,
            method: request.method,
            code: error instanceof BrowserError ? error.code : "render_failed",
            reason: error instanceof BrowserError ? error.message : "Resource transport failed.",
          }),
        );
      }
      result = { ok: false, code: error instanceof BrowserError ? error.code : "render_failed" };
    }
    await this.check();
    if (signal.aborted) return;
    const temporary = `${ROOT}/${request.id}.response.tmp`,
      final = `${ROOT}/${request.id}.response.json`;
    await this.options.sandbox.fs.uploadFile(
      Buffer.from(JSON.stringify({ protocol: 1, id: request.id, ...result })),
      temporary,
      10,
    );
    await this.check();
    await this.options.sandbox.fs.moveFiles(temporary, final);
    this.completed.add(filename);
  }
  private async pump(signal: AbortSignal) {
    await this.check();
    const files = await this.options.sandbox.fs.listFiles(ROOT).catch((error) => {
      if (isBrowserResourceMissing(error)) return [];
      throw error;
    });
    const pending = files.filter(
      (file) => /^[a-f0-9-]{36}\.request\.json$/.test(file.name) && !this.completed.has(file.name),
    );
    if (pending.length > 160 || pending.some((file) => file.size > 16384))
      throw new BrowserError("security_gate_failed", "Invalid page request queue.");
    await Promise.all(pending.slice(0, 6).map((file) => this.handle(file.name, signal)));
  }
  async runDuring<T>(work: () => Promise<T>): Promise<T> {
    await this.check();
    if (this.stop.signal.aborted)
      throw new BrowserError("cancelled", "Browser networking is closed.");
    const signal = AbortSignal.any([this.options.signal, this.stop.signal]);
    this.background ??= (async () => {
      try {
        while (!signal.aborted) {
          await this.pump(signal);
          if (!signal.aborted) await Bun.sleep(this.foreground ? 100 : 750);
        }
      } catch (error) {
        if (!signal.aborted) {
          this.failure = error;
          this.stop.abort();
        }
      }
    })();
    if (this.failure) throw this.failure;
    this.foreground++;
    try {
      return await Promise.race([
        work(),
        this.background.then(() => {
          throw this.failure ?? new BrowserError("cancelled", "Browser networking stopped.");
        }),
      ]);
    } finally {
      this.foreground--;
    }
  }
  async close() {
    this.stop.abort();
    await this.background;
  }
}
