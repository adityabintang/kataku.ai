import { createBrowserV2Client, browserV2Failure } from "./client";
import { browserV2ImageBuilder } from "./image";
import { BrowserV2Adapter, isBrowserResourceMissing, type BrowserSandbox } from "./adapter";
import { BrowserControllerTransport } from "../transport";
import { BrowserNetworkBroker } from "../network-broker";
import type { BrowserIdentity } from "../types";

const { client, close } = createBrowserV2Client();
const adapter = new BrowserV2Adapter();
let sandbox: BrowserSandbox | undefined;
const engine = process.argv[2] === "chromium" ? "chromium" : "blood";
const name =
  (engine === "blood"
    ? process.env.DAYTONA_BROWSER_LIGHT_SNAPSHOT
    : process.env.DAYTONA_BROWSER_FULL_SNAPSHOT
  )?.trim() || `kataku-browser-${engine === "blood" ? "light" : "full"}-sdk2-v6`;
try {
  if ((await client.currentApiKey()).projectId !== "e4fe2937-31af-497f-a2ed-65b5b4a24e2f")
    throw new Error("Unexpected development project.");
  const { builder, manifest } = await browserV2ImageBuilder(engine);
  let image = await client.images.get(name).catch((error) => {
    if (isBrowserResourceMissing(error)) return undefined;
    throw error;
  });
  const reused = Boolean(image);
  if (!image) {
    image = await client.images.build(builder, { name });
    console.log(JSON.stringify({ phase: "image-submitted", id: image.id, name }));
  }
  image = await client.images.get(image.id, { wait: "ready", timeoutSeconds: 600 });
  if (image.status !== "ready") throw new Error("Browser image not ready.");
  sandbox = await adapter.create({
    name: `kataku-browser-setup-${crypto.randomUUID()}`,
    snapshot: image.id,
    engine,
    labels: { app: "kataku", "kataku-purpose": "browser-preflight" },
  });
  const observed = JSON.parse(
    (await sandbox.fs.downloadFile("/opt/kataku-browser/controller/manifest.json")).toString(
      "utf8",
    ),
  );
  if (observed.sha256 !== manifest.sha256 || observed.protocol !== manifest.protocol)
    throw new Error("Existing image manifest mismatch: use a new versioned image name.");
  for (const fixture of engine === "blood"
    ? ["security-fixture-smoke.mjs", "fixture-smoke.mjs blood"]
    : ["fixture-smoke.mjs chromium"]) {
    const result = await sandbox.process.executeCommand(
      `node /opt/kataku-browser/controller/${fixture}`,
      "/opt/kataku-browser",
      { PLAYWRIGHT_BROWSERS_PATH: "/opt/ms-playwright" },
      100,
    );
    console.log(JSON.stringify({ phase: fixture, ...result }));
    if (result.exitCode !== 0) throw new Error("Browser fixture failed.");
  }
  const signal = AbortSignal.timeout(120000);
  const identity: BrowserIdentity = {
    organizationId: crypto.randomUUID(),
    userId: crypto.randomUUID(),
    conversationId: crypto.randomUUID(),
    runId: crypto.randomUUID(),
  };
  const assertOwnership = async () => {
    if (signal.aborted) throw new Error("Fixture lease expired.");
  };
  const broker = new BrowserNetworkBroker({ sandbox, signal, assertOwnership });
  const transport = new BrowserControllerTransport({
    sandbox,
    identity,
    engine,
    signal,
    assertOwnership,
    networkBroker: broker,
    lease: { owner: crypto.randomUUID(), version: 1, expiresAt: Date.now() + 120000 },
  });
  const result = await transport.dispatch(
    { action: "open_url", url: "https://example.com/" },
    crypto.randomUUID(),
  );
  console.log(
    JSON.stringify({
      phase: "mediated-public-smoke",
      ok: result.ok,
      title: result.ok ? result.page?.title : undefined,
      ownership: "fixture callback; not PostgreSQL",
    }),
  );
  if (!result.ok || result.page?.title !== "Example Domain" || !result.page.text.length)
    throw new Error("Public transport smoke failed.");
  const capture = await transport.dispatch({ action: "screenshot" }, crypto.randomUUID());
  console.log(JSON.stringify({ phase: "mediated-public-capture", result: capture }));
  if (!capture.ok || !capture.capture) throw new Error("Public screenshot failed.");
  await transport.dispatch({ action: "close" }, crypto.randomUUID());
  console.log(JSON.stringify({ phase: "ready", name, imageId: image.id, reused, manifest }));
} catch (error) {
  console.error(JSON.stringify(browserV2Failure(error)));
  process.exitCode = 1;
} finally {
  try {
    if (sandbox) {
      await adapter.delete(sandbox);
      console.log(JSON.stringify({ deleted: sandbox.id }));
    }
  } catch (error) {
    console.error(JSON.stringify({ phase: "cleanup-failed", ...browserV2Failure(error) }));
    process.exitCode = 1;
  }
  await adapter.close();
  await close();
}
