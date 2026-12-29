import { DaytonaNotFoundError } from "@daytona/sdk";
import { createDaytonaClient, frontendSnapshotImage } from "./daytona-sandbox";

const daytona = createDaytonaClient();
const name = process.env.DAYTONA_FRONTEND_SNAPSHOT || "kataku-frontend-v1";
const existing = await daytona.snapshot.get(name).catch((error) => {
  if (error instanceof DaytonaNotFoundError) return null;
  throw error;
});
const snapshot =
  existing ??
  (await daytona.snapshot.create(
    {
      name,
      image: frontendSnapshotImage(),
      resources: { cpu: 1, memory: 1, disk: 3 },
    },
    { timeout: 600 },
  ));
if (snapshot.state !== "active") throw new Error(`Snapshot ${name} berstatus ${snapshot.state}.`);
console.log(`DAYTONA_FRONTEND_SNAPSHOT=${snapshot.name}`);
