import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { BrowserV2Adapter, type BrowserSandbox } from "./v2/adapter";
import { BrowserControllerTransport } from "./transport";
import { BrowserNetworkBroker } from "./network-broker";
import { loadBrowserConfig } from "./config";
import { browserV2Failure } from "./v2/client";
const config = loadBrowserConfig({ ...process.env, BROWSER_ENABLED: "true" });
if (!config.enabled) throw new Error("Configuration required.");
const adapter = new BrowserV2Adapter(),
  rows: unknown[] = [];
try {
  for (const [name, url, expected] of [
    ["React", "https://react.dev/learn", /React/],
    ["Vue", "https://vuejs.org/guide/introduction.html", /Vue/],
    ["Next.js", "https://nextjs.org/docs", /Next\.js/],
    ["QashierWise", "https://qashierwise.com/", /WhatsApp/i],
  ] as const) {
    if (process.argv[2] && process.argv[2] !== name) continue;
    let sandbox: BrowserSandbox | undefined;
    try {
      sandbox = await adapter.create({
        name: `kataku-browser-sites-${crypto.randomUUID()}`,
        snapshot: config.lightSnapshot,
        labels: { app: "kataku", "kataku-purpose": "browser-preflight" },
      });
      const signal = AbortSignal.timeout(90000),
        assertOwnership = async () => {
          if (signal.aborted) throw new Error("Fixture operation expired.");
        };
      const networkBroker = new BrowserNetworkBroker({ sandbox, signal, assertOwnership });
      const transport = new BrowserControllerTransport({
        sandbox,
        signal,
        assertOwnership,
        networkBroker,
        engine: "blood",
        identity: {
          organizationId: crypto.randomUUID(),
          userId: crypto.randomUUID(),
          conversationId: crypto.randomUUID(),
          runId: crypto.randomUUID(),
        },
        lease: { owner: crypto.randomUUID(), version: 1, expiresAt: Date.now() + 90000 },
      });
      let opened = await transport.dispatch({ url }, crypto.randomUUID());
      if (
        (opened.ok && !opened.page?.text.length) ||
        (!opened.ok && opened.error.code === "empty_content")
      )
        opened = await transport.dispatch({ action: "wait", timeoutMs: 2000 }, crypto.randomUUID());
      const enough =
        opened.ok &&
        Boolean(opened.page && opened.page.text.length > 200 && expected.test(opened.page.text));
      const row = {
        name,
        url,
        ok: enough,
        ...(opened.ok
          ? {
              title: opened.page?.title,
              chars: opened.page?.text.length,
              headings: opened.page?.headings,
              engine: opened.activity.engine,
            }
          : { error: opened.error }),
        ownership: "trusted fixture callback, not PostgreSQL",
      };
      rows.push(row);
      console.log(JSON.stringify(row));
      if (!enough) process.exitCode = 1;
      await transport.dispatch({ action: "close" }, crypto.randomUUID()).catch(() => {});
    } catch (error) {
      const row = { name, url, ok: false, error: browserV2Failure(error) };
      rows.push(row);
      console.error(JSON.stringify(row));
      process.exitCode = 1;
    } finally {
      if (sandbox) await adapter.delete(sandbox);
    }
  }
  await mkdir(resolve(import.meta.dir, "../../../../.tmp"), { recursive: true });
  await Bun.write(
    resolve(
      import.meta.dir,
      `../../../../.tmp/browser-sites${process.argv[2] ? "-" + process.argv[2].replace(/[^a-z0-9]/gi, "_") : ""}.json`,
    ),
    JSON.stringify(
      {
        at: new Date().toISOString(),
        scope:
          "Real public read-only Blood renders through v2 deny-all VM and backend mediation; no login/forms/clicks/downloads.",
        rows,
      },
      null,
      2,
    ),
  );
} finally {
  await adapter.close();
}
