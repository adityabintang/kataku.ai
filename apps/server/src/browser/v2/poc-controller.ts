import { browserV2ImageBuilder } from "./image";
import { createBrowserV2Client, browserV2Failure } from "./client";

const { client, close } = createBrowserV2Client();
const name = `kataku-browser-v2-fixture-${crypto.randomUUID()}`;
let imageId: string | undefined;
let sandbox: Awaited<ReturnType<typeof client.get>> | undefined;
let acceptedId: string | undefined;
const engine = process.argv[2] ?? "blood";
try {
  if (engine !== "blood" && engine !== "chromium") throw new Error("Expected blood or chromium.");
  if ((await client.currentApiKey()).projectId !== "e4fe2937-31af-497f-a2ed-65b5b4a24e2f")
    throw new Error("Unexpected development project.");
  const { builder, manifest } = await browserV2ImageBuilder(engine);
  console.log(JSON.stringify({ phase: "image-build", manifest }));
  let image = await client.images.build(builder, { idleExpirySeconds: 1800 });
  imageId = image.id;
  console.log(JSON.stringify({ phase: "image-submitted", id: imageId }));
  image = await client.images.get(imageId, { wait: "ready", timeoutSeconds: 600 });
  if (image.status !== "ready") throw new Error(`Image not ready: ${image.status}`);
  sandbox = await client.create(imageId, {
    name,
    idempotencyKey: name,
    persistent: false,
    user: "node",
    labels: { app: "kataku", purpose: "browser-v2-poc" },
    networkPolicy: { blockAll: true },
    lifecyclePolicy: {
      timeoutSeconds: 600,
      onTimeout: "delete",
      idleExpirySeconds: 300,
      onIdleTimeout: "delete",
      wakeOnRequest: false,
    },
    resources: { cpu: 1, cpuMax: 1, memoryMib: 2048, memoryMaxMib: 2048, diskMib: 5120 },
    createTimeoutSeconds: 90,
    waitSeconds: 45,
  });
  acceptedId = sandbox.id;
  const deadline = Date.now() + 100_000;
  do {
    await sandbox.refreshData();
    if (sandbox.state === "started") break;
    await Bun.sleep(2000);
  } while (Date.now() < deadline);
  if (sandbox.state !== "started") throw new Error(`Sandbox not ready: ${sandbox.state}`);
  const policy = await sandbox.getNetworkPolicy();
  if (
    !policy.applied?.blockAll ||
    policy.appliedRevision !== policy.desiredRevision ||
    policy.applied.allowDomains?.length
  )
    throw new Error("Block-all not confirmed.");
  for (const fixture of engine === "chromium"
    ? ["fixture-smoke.mjs"]
    : ["security-fixture-smoke.mjs", "fixture-smoke.mjs"]) {
    const result = await sandbox.exec(
      {
        argv: [
          "node",
          `/opt/kataku-browser/controller/${fixture}`,
          ...(fixture === "fixture-smoke.mjs" ? [engine] : []),
        ],
      },
      {
        cwd: "/opt/kataku-browser",
        user: "node",
        env: { PLAYWRIGHT_BROWSERS_PATH: "/opt/ms-playwright" },
        executionTimeoutSeconds: 100,
        timeoutSeconds: 110,
      },
    );
    console.log(
      JSON.stringify({
        phase: fixture,
        id: sandbox.id,
        exitCode: result.exitCode,
        stdout: result.stdout.slice(0, 10000),
        stderr: result.stderr.slice(0, 1000),
      }),
    );
    if (result.exitCode !== 0) throw new Error(`Failed ${fixture}`);
  }
} catch (error) {
  acceptedId ??= (error as { sandboxId?: string }).sandboxId;
  console.error(JSON.stringify({ phase: "failed", ...browserV2Failure(error) }));
  process.exitCode = 1;
} finally {
  try {
    if (sandbox || acceptedId) {
      await client.delete(sandbox ?? acceptedId!, { timeoutSeconds: 45 });
      console.log(JSON.stringify({ phase: "sandbox-deleted", id: sandbox?.id ?? acceptedId }));
    }
  } catch (error) {
    console.error(JSON.stringify({ phase: "cleanup-failed", ...browserV2Failure(error) }));
    process.exitCode = 1;
  }
  try {
    if (imageId) {
      await client.images.delete(imageId);
      console.log(JSON.stringify({ phase: "image-deleted", id: imageId }));
    }
  } catch (error) {
    console.error(JSON.stringify({ phase: "image-cleanup-failed", ...browserV2Failure(error) }));
    process.exitCode = 1;
  }
  await close();
}
