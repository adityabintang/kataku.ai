import { readFile } from "node:fs/promises";
import { BrowserV2Adapter, type BrowserSandbox } from "./v2/adapter";
import { createBrowserV2Client, browserV2Failure } from "./v2/client";
import { loadBrowserConfig } from "./config";
const config = loadBrowserConfig({ ...process.env, BROWSER_ENABLED: "true" });
if (!config.enabled) throw new Error("Configuration required.");
const adapter = new BrowserV2Adapter(),
  { client, close } = createBrowserV2Client();
try {
  for (const engine of ["blood", "chromium"] as const) {
    let sandbox: BrowserSandbox | undefined;
    try {
      sandbox = await adapter.create({
        name: `kataku-browser-security-${crypto.randomUUID()}`,
        snapshot: engine === "blood" ? config.lightSnapshot : config.fullSnapshot,
        engine,
        labels: { app: "kataku", "kataku-purpose": "browser-preflight" },
      });
      const native = await client.get(sandbox.id);
      await native.fs.writeBytes(
        "/tmp/kataku-security-engine-smoke.mjs",
        await readFile(new URL("./controller/security-engine-smoke.mjs", import.meta.url)),
        { atomic: true },
      );
      const result = await sandbox.process.executeCommand(
        `node /tmp/kataku-security-engine-smoke.mjs ${engine}`,
        "/opt/kataku-browser",
        { PLAYWRIGHT_BROWSERS_PATH: "/opt/ms-playwright" },
        90,
      );
      console.log(
        JSON.stringify({
          engine,
          exitCode: result.exitCode,
          result: result.result,
          stderr: result.stderr?.slice(0, 1200),
        }),
      );
      if (result.exitCode !== 0) process.exitCode = 1;
    } finally {
      if (sandbox) await adapter.delete(sandbox);
    }
  }
} catch (error) {
  console.error(JSON.stringify(browserV2Failure(error)));
  process.exitCode = 1;
} finally {
  await adapter.close();
  await close();
}
