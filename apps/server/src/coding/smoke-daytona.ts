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
    return code.exitCode === 0 && sh.exitCode === 0;
  },
);

console.log(out ? "OK: sandbox dibuat, dijalankan, dan dihapus" : "FAIL");
process.exit(out ? 0 : 1);
