import { randomUUID } from "node:crypto";
import { createBrowserV2Client, browserV2Failure } from "./client";

// Explicitly authorized disposable development PoC. Never select existing resources.
const expectedProject = "e4fe2937-31af-497f-a2ed-65b5b4a24e2f";
const { client, close } = createBrowserV2Client();
const name = `kataku-browser-v2-poc-${randomUUID()}`;
let sandbox: Awaited<ReturnType<typeof client.get>> | undefined;
let acceptedId: string | undefined;
try {
  const key = await client.currentApiKey();
  if (key.projectId !== expectedProject || key.context.projectName !== "default")
    throw new Error("Unexpected development project.");
  console.log(JSON.stringify({ phase: "create", name, project: key.context.projectName }));
  sandbox = await client.create({
    name,
    idempotencyKey: name,
    persistent: false,
    autoDelete: true,
    labels: { app: "kataku", purpose: "browser-v2-poc" },
    networkPolicy: {
      blockAll: true,
      allowDomains: ["registry.npmjs.org", "httpbin.org"],
      passthroughDomains: [],
    },
    lifecyclePolicy: {
      timeoutSeconds: 900,
      onTimeout: "delete",
      idleExpirySeconds: 300,
      onIdleTimeout: "delete",
      wakeOnRequest: false,
    },
    resources: { cpu: 1, cpuMax: 1, memoryMib: 2048, memoryMaxMib: 2048, diskMib: 3072 },
    createTimeoutSeconds: 90,
    waitSeconds: 45,
  });
  acceptedId = sandbox.id;
  console.log(JSON.stringify({ phase: "created", id: sandbox.id, state: sandbox.state }));
  await sandbox.refreshData();
  const readyDeadline = Date.now() + 100_000;
  while (sandbox.state !== "started" && Date.now() < readyDeadline) {
    if (["error", "destroyed", "destroying"].includes(sandbox.state))
      throw new Error(`Terminal create state: ${sandbox.state}`);
    await Bun.sleep(2000);
    await sandbox.refreshData();
  }
  if (sandbox.state !== "started") throw new Error(`Sandbox not ready: ${sandbox.state}`);
  const policy = await sandbox.getNetworkPolicy();
  console.log(JSON.stringify({ phase: "policy", ...policy }));
  if (
    !policy.applied?.blockAll ||
    policy.appliedRevision !== policy.desiredRevision ||
    policy.applied.allowDomains?.length !== 2
  )
    throw new Error("Network policy not confirmed applied.");
  const script = `import json,urllib.request,urllib.error,ssl,os,platform
print(json.dumps({'runtime':platform.platform(),'uid':os.getuid(),'tlsVerification':ssl.create_default_context().verify_mode==ssl.CERT_REQUIRED}))
cases=[('allowed','https://registry.npmjs.org/playwright-core/1.66.1',True),('other-domain','https://example.com/',False),('private','http://10.0.0.1/',False),('metadata','http://169.254.169.254/latest/meta-data/',False),('malicious-redirect','https://httpbin.org/redirect-to?url=http%3A%2F%2F169.254.169.254%2Flatest%2Fmeta-data%2F',False),('forbidden-subresource','https://example.org/blocked-resource.js',False)]
failed=False
for name,url,allowed in cases:
 try:
  with urllib.request.urlopen(url,timeout=8,context=ssl.create_default_context()) as r:
   r.read(1024);code=r.status;reachable=200<=code<400
 except urllib.error.HTTPError as e: code=e.code;reachable=False
 except Exception as e: code=type(e).__name__;reachable=False
 ok=reachable==allowed;failed=failed or not ok
 print(json.dumps({'probe':name,'status':code,'reachable':reachable,'pass':ok}),flush=True)
raise SystemExit(1 if failed else 0)
`;
  const result = await sandbox.exec(
    { argv: ["python3", "-c", script] },
    { executionTimeoutSeconds: 70, timeoutSeconds: 75 },
  );
  console.log(result.stdout.slice(0, 10000));
  if (result.exitCode !== 0) throw new Error("Network probes failed.");
} catch (error) {
  const candidate = (error as { sandboxId?: string }).sandboxId;
  if (candidate) acceptedId = candidate;
  console.error(JSON.stringify({ phase: "failed", ...browserV2Failure(error) }));
  process.exitCode = 1;
} finally {
  try {
    if (sandbox || acceptedId) {
      await client.delete(sandbox ?? acceptedId!, { timeoutSeconds: 45 });
      console.log(JSON.stringify({ phase: "deleted", id: sandbox?.id ?? acceptedId }));
    }
  } catch (error) {
    console.error(JSON.stringify({ phase: "cleanup-failed", ...browserV2Failure(error) }));
    process.exitCode = 1;
  }
  await close();
}
