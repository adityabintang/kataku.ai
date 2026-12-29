import type { Sandbox } from "@daytona/sdk";
import { raceAbort, shellQuote, WorkspaceError } from "./workspace";

export type LogSink = (kind: "stdout" | "stderr", text: string) => void;

export async function streamCommand(
  sandbox: Sandbox,
  command: string,
  cwd: string,
  timeout: number,
  log: LogSink,
  signal?: AbortSignal,
) {
  const id = "kataku-" + crypto.randomUUID();
  const proc = sandbox.process;
  const deadline = AbortSignal.timeout(timeout);
  const stop = signal ? AbortSignal.any([signal, deadline]) : deadline;
  let result = "";
  const receive = (kind: "stdout" | "stderr") => (chunk: string) => {
    if (stop.aborted) return;
    if (result.length < 64000) result += chunk.slice(0, 64000 - result.length);
    log(kind, chunk);
  };
  if (stop.aborted) throw new WorkspaceError("cancelled", "Dihentikan.");
  await proc.createSession(id);
  try {
    const cmd = await raceAbort(
      proc.executeSessionCommand(id, {
        command: `cd ${shellQuote(cwd)} && timeout -k 2 ${Math.ceil(timeout / 1000)}s sh -c ${shellQuote(command)}`,
        runAsync: true,
      }),
      stop,
    );
    const key = cmd.cmdId;
    if (!key) throw new Error("ID perintah Daytona tidak tersedia.");
    await raceAbort(
      proc.getSessionCommandLogs(id, key, receive("stdout"), receive("stderr")),
      stop,
    );
    while (!stop.aborted) {
      const state = await raceAbort(proc.getSessionCommand(id, key), stop);
      if (state.exitCode === 124) throw new WorkspaceError("timeout", "Waktu eksekusi habis.");
      if (state.exitCode != null) return { result, exitCode: state.exitCode };
      await Bun.sleep(150);
    }
    throw new WorkspaceError("cancelled", "Dihentikan.");
  } catch (error) {
    if (deadline.aborted) throw new WorkspaceError("timeout", "Waktu eksekusi habis.");
    throw error;
  } finally {
    await proc.deleteSession(id).catch(() => undefined);
  }
}
