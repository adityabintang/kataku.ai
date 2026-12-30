/** Developer-invoked browser regression command using a disposable profile/DB. */
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const runtime = process.argv[2] ?? "openai-agents";
assert.ok(runtime === "legacy" || runtime === "openai-agents", "Choose legacy or openai-agents");
const daytona = process.argv.includes("--daytona");
const approval = process.argv.includes("--approval");
assert.ok(!(daytona && approval), "Use separate Daytona and memory approval runs");
if (daytona) assert.ok(process.env.DAYTONA_API_KEY, "DAYTONA_API_KEY is required for live preview");
const candidates = [process.env.ARTIFACT_SMOKE_BROWSER,
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Google/Chrome/Application/chrome.exe"].filter(Boolean) as string[];
let executable: string | undefined;
for (const candidate of candidates) {
  if (await Bun.file(candidate).exists()) { executable = candidate; break; }
}
assert.ok(executable, "Set ARTIFACT_SMOKE_BROWSER to a Chromium/Edge executable");
assert.ok(await Bun.file(resolve(import.meta.dir, "../../web/dist/index.html")).exists(),
  "Build frontend first: bun run --cwd apps/web build");
const child = Bun.spawn([process.execPath, fileURLToPath(new URL("./smoke-artifacts.ts", import.meta.url))], {
  cwd: resolve(import.meta.dir, ".."), stdin: "ignore", stdout: "inherit", stderr: "inherit",
  env: { ...process.env, AGENT_RUNTIME: runtime, AGENT_PERSISTENT_ENABLED: "false",
    AGENT_SDK_PILOT_ORG_IDS: "", ARTIFACT_SMOKE_BROWSER: executable,
    ARTIFACT_SMOKE_DAYTONA: daytona ? "1" : "0", ARTIFACT_SMOKE_LIVE_MODEL: "0", ARTIFACT_SMOKE_MEMORY_REPOSITORY: approval ? "1" : "0" },
});
process.exitCode = await child.exited;
