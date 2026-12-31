import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { BrowserV2Adapter, type BrowserSandbox } from "./v2/adapter";
import { createBrowserV2Client, browserV2Failure } from "./v2/client";
import { loadBrowserConfig } from "./config";

if (!process.argv.includes("--run")) throw new Error("Explicit --run required.");
const config = loadBrowserConfig({ ...process.env, BROWSER_ENABLED: "true" });
if (!config.enabled) throw new Error("Browser configuration required.");
const adapter = new BrowserV2Adapter(),
  { client, close } = createBrowserV2Client();
const rows: Array<Record<string, unknown>> = [];
try {
  if ((await client.currentApiKey()).projectId !== "e4fe2937-31af-497f-a2ed-65b5b4a24e2f")
    throw new Error("Authorized development project required.");
  for (let sample = 0; sample < 3; sample++)
    for (const engine of (sample % 2 ? ["chromium", "blood"] : ["blood", "chromium"]) as Array<
      "blood" | "chromium"
    >) {
      let sandbox: BrowserSandbox | undefined;
      const started = performance.now();
      let polling = false;
      const metrics: Array<{
        cpuCount: number;
        cpuUtilization: number;
        memoryUsageBytes: number;
        memoryTotalBytes: number;
        diskUsageBytes: number;
      }> = [];
      try {
        sandbox = await adapter.create({
          name: `kataku-browser-benchmark-${crypto.randomUUID()}`,
          snapshot: engine === "blood" ? config.lightSnapshot : config.fullSnapshot,
          engine,
          labels: {
            app: "kataku",
            "kataku-purpose": "browser-preflight",
            "browser-benchmark": "bb14",
          },
        });
        const provisioningMs = performance.now() - started,
          native = await client.get(sandbox.id);
        polling = true;
        const poll = (async () => {
          while (polling) {
            metrics.push(await native.metrics());
            if (polling) await Bun.sleep(250);
          }
        })();
        const actionStart = performance.now();
        const result = await sandbox.process.executeCommand(
          `node /opt/kataku-browser/controller/fixture-smoke.mjs ${engine}`,
          "/opt/kataku-browser",
          { PLAYWRIGHT_BROWSERS_PATH: "/opt/ms-playwright" },
          100,
        );
        const fixtureMs = performance.now() - actionStart;
        polling = false;
        await poll;
        if (result.exitCode !== 0)
          throw new Error(`Fixture failed: ${result.stderr?.slice(0, 300)}`);
        const fixture = JSON.parse(result.result);
        const cleanupStart = performance.now();
        await adapter.delete(sandbox);
        sandbox = undefined;
        const lifetimeSeconds = (performance.now() - started) / 1000,
          cores = engine === "blood" ? 0.5 : 1,
          ramGiB = engine === "blood" ? 2 : 4;
        const row = {
          engine,
          sample,
          provisioningMs,
          fixtureMs,
          cleanupMs: performance.now() - cleanupStart,
          lifetimeSeconds,
          allocatedCores: cores,
          allocatedRamGiB: ramGiB,
          requestedEphemeralDiskGiB: engine === "blood" ? 3 : 5,
          fixturePassed: fixture.fixtureController === "PASS",
          captureBytes: fixture.captureBytes,
          metricSamples: metrics.length,
          visibleCpuCount: metrics.at(-1)?.cpuCount,
          sampledPeakMemoryBytes: Math.max(...metrics.map((m) => m.memoryUsageBytes)),
          sampledCpuUtilizationRaw: metrics.map((m) => m.cpuUtilization),
          estimatedUpperComputeUsdBaseOnDemand:
            (lifetimeSeconds / 3600) * (cores * 0.101 + ramGiB * 0.0162),
        };
        rows.push(row);
        console.log(JSON.stringify(row));
      } finally {
        polling = false;
        if (sandbox) await adapter.delete(sandbox);
      }
    }
  const report = {
    observedAt: new Date().toISOString(),
    scope:
      "Real Daytona v2 default development project; 3 fresh sandboxes/engine; identical trusted JS/click/scroll/back/cursor/PNG fixture; alternating order; no model or public-network latency.",
    caveats: [
      "Small sample; not a production performance claim.",
      "Sampled memory is not an OS peak. CPU utilization retained as provider raw values.",
      "Cost is an illustrative upper estimate using whole local create-to-confirmed-delete time and base on-demand USD0.101/core-hour + USD0.0162/GiB-hour. Actual CPU type, region, credits and billing intervals differ; image storage/model/R2 excluded.",
    ],
    pricingSource: "https://www.daytona.com/pricing",
    rows,
  };
  await mkdir(resolve(import.meta.dir, "../../../../.tmp"), { recursive: true });
  await Bun.write(
    resolve(import.meta.dir, "../../../../.tmp/browser-benchmark.json"),
    JSON.stringify(report, null, 2),
  );
} catch (error) {
  console.error(JSON.stringify(browserV2Failure(error)));
  process.exitCode = 1;
} finally {
  await adapter.close();
  await close();
}
