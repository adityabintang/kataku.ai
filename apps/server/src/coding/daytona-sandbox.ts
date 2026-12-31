import {
  Daytona,
  DaytonaError,
  DaytonaNotFoundError,
  DaytonaRateLimitError,
  Image,
  type Sandbox,
} from "@daytona/sdk";
import { fileURLToPath } from "node:url";
import { WorkspaceError } from "./workspace";

const RETRYABLE_STATUS = new Set([408, 500, 502, 503, 504]);
const DEFAULT_CODING_API_URL = "https://app.daytona.io/api";

// Reject the v2 cloud root before dispatch. A 404 after create() starts
// can also come from polling a sandbox that already exists.
export function validateWorkspaceEndpoint(apiUrl: string): void {
  if (/^https:\/\/api\.daytona\.com\/*$/i.test(apiUrl.trim())) {
    throw new WorkspaceError(
      "invalid_input",
      `Coding workspaces require DAYTONA_API_URL=${DEFAULT_CODING_API_URL}. Use DAYTONA_V2_API_URL for browser v2.`,
    );
  }
}

export interface DaytonaConfig {
  apiKey: string;
  apiUrl: string;
  snapshot: string;
}

export function loadDaytonaConfig(env: NodeJS.ProcessEnv = process.env): DaytonaConfig {
  const apiKey = env.DAYTONA_API_KEY;
  if (!apiKey) throw new Error("DAYTONA_API_KEY is not set");
  return {
    apiKey,
    apiUrl: env.DAYTONA_API_URL ?? DEFAULT_CODING_API_URL,
    snapshot: env.DAYTONA_SNAPSHOT ?? "daytona-small",
  };
}

export interface TaskSandboxOptions {
  taskId: string;
  userId: string;
  ephemeral?: boolean;
  autoStopMinutes?: number;
  ttlMinutes?: number;
}

export async function withRetry<T>(fn: () => Promise<T>, maxRetries = 5): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const last = attempt >= maxRetries - 1;
    try {
      return await fn();
    } catch (err) {
      if (err instanceof DaytonaNotFoundError || last) throw err;
      if (err instanceof DaytonaRateLimitError) {
        const headers = err.headers as Record<string, string> | undefined;
        const key = Object.keys(headers ?? {}).find((k) =>
          k.toLowerCase().startsWith("retry-after"),
        );
        const wait = key && headers ? Number(headers[key]) : 2 ** attempt;
        await Bun.sleep((Number.isFinite(wait) ? wait : 2 ** attempt) * 1000);
        continue;
      }
      if (err instanceof DaytonaError && err.statusCode && RETRYABLE_STATUS.has(err.statusCode)) {
        await Bun.sleep(2 ** attempt * 1000);
        continue;
      }
      throw err;
    }
  }
}

export function createDaytonaClient(config: DaytonaConfig = loadDaytonaConfig()): Daytona {
  return new Daytona({ apiKey: config.apiKey, apiUrl: config.apiUrl });
}

export function frontendSnapshotImage() {
  return Image.fromDockerfile(
    fileURLToPath(new URL("../../coding-frontend.Dockerfile", import.meta.url)),
  );
}

export async function createTaskSandbox(
  daytona: Daytona,
  environment: string | Image,
  opts: TaskSandboxOptions,
): Promise<Sandbox> {
  const params = {
    language: "typescript" as const,
    labels: { app: "kataku", task: opts.taskId, user: opts.userId },
    autoStopInterval: opts.autoStopMinutes ?? 15,
    ...(opts.ephemeral ? { ephemeral: true } : { autoDeleteInterval: 60 }),
    ttlMinutes: opts.ttlMinutes ?? 120,
  };
  return withRetry(
    () =>
      typeof environment === "string"
        ? daytona.create({ ...params, snapshot: environment })
        : daytona.create(
            { ...params, image: environment, resources: { cpu: 1, memory: 1, disk: 3 } },
            { timeout: 180 },
          ),
    typeof environment === "string" ? 5 : 1,
  );
}

export async function withTaskSandbox<T>(
  daytona: Daytona,
  snapshot: string,
  opts: TaskSandboxOptions,
  fn: (sandbox: Sandbox) => Promise<T>,
): Promise<T> {
  const sandbox = await createTaskSandbox(daytona, snapshot, opts);
  try {
    return await fn(sandbox);
  } finally {
    // Cleanup is part of the task's result: a failed delete must not be
    // reported as a successful lifecycle or leave an unnoticed cloud sandbox.
    await sandbox.delete(60);
  }
}
