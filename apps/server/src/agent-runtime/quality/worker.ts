import { parentPort } from "node:worker_threads";
import { restrictFetch } from "./network";
import { type Job, simulate } from "./simulate";

if (parentPort) restrictFetch();

parentPort?.on("message", async (job: Job) => {
  const result = await simulate(
    job,
    () =>
      new Promise<never>(() => {
        parentPort!.postMessage("stop-after-receipt");
      }),
  );
  parentPort!.postMessage(result);
});
