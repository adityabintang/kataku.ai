import { streamCommand } from "./session";
import { createDaytonaClient, loadDaytonaConfig, withTaskSandbox } from "./daytona-sandbox";

const config = loadDaytonaConfig();
const daytona = createDaytonaClient(config);

const out = await withTaskSandbox(
  daytona,
  config.snapshot,
  { taskId: "smoke", userId: "system", ephemeral: true, autoStopMinutes: 5, ttlMinutes: 30 },
  async (sandbox) => {
    console.log(
      `sandbox ${sandbox.id} state=${sandbox.state} cpu=${sandbox.cpu} mem=${sandbox.memory} disk=${sandbox.disk}`,
    );
    const sh = await sandbox.process.executeCommand(
      "uname -a && whoami && pwd",
      undefined,
      undefined,
      30,
    );
    console.log(`exit=${sh.exitCode}\n${sh.result}`);
    const code = await sandbox.process.codeRun('console.log("Hello World from", process.version)');
    console.log(`exit=${code.exitCode}\n${code.result}`);
    const chunks: string[] = [];
    const command = await streamCommand(
      sandbox,
      "echo first; sleep 1; echo second >&2",
      "/tmp",
      10000,
      (kind, text) => chunks.push(kind + ":" + text.trim()),
    );
    console.log("Stream", chunks, command.exitCode);
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 1500);
    const stopped = await streamCommand(
      sandbox,
      "sleep 15",
      "/tmp",
      20000,
      () => {},
      abort.signal,
    ).then(
      () => false,
      () => abort.signal.aborted,
    );
    clearTimeout(timer);
    await sandbox.process.createSession("test-preview");
    await sandbox.process.executeSessionCommand("test-preview", {
      command:
        "mkdir -p /tmp/preview && echo hello > /tmp/preview/index.html && python3 -m http.server 4173 --directory /tmp/preview",
      runAsync: true,
    });
    const check = await sandbox.process.executeCommand(
      "curl -fsS --retry 5 --retry-connrefused http://localhost:4173/",
    );
    const { url } = await sandbox.getSignedPreviewUrl(4173, 60);
    const page = await fetch(url, { headers: { "X-Daytona-Skip-Preview-Warning": "true" } });
    const ready = page.ok && (await page.text()).trim() === "hello";
    console.log("Stop", stopped, "Preview", ready, page.status);
    return (
      stopped &&
      ready &&
      check.exitCode === 0 &&
      command.exitCode === 0 &&
      chunks.includes("stdout:first") &&
      chunks.includes("stderr:second") &&
      code.exitCode === 0 &&
      sh.exitCode === 0
    );
  },
);

console.log(out ? "OK: sandbox dibuat, dijalankan, dan dihapus" : "FAIL");
process.exit(out ? 0 : 1);
