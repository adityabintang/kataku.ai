import {
  Daytona,
  DaytonaError,
  DaytonaNotFoundError,
  DaytonaRateLimitError,
  type Sandbox,
} from "@daytona/sdk";

const RETRYABLE_STATUS = new Set([408, 500, 502, 503, 504]);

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
    apiUrl: env.DAYTONA_API_URL ?? "https://app.daytona.io/api",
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

export async function createTaskSandbox(
  daytona: Daytona,
  snapshot: string,
  opts: TaskSandboxOptions,
): Promise<Sandbox> {
  return withRetry(() =>
    daytona.create({
      snapshot,
      language: "typescript",
      labels: { app: "kataku", task: opts.taskId, user: opts.userId },
      autoStopInterval: opts.autoStopMinutes ?? 15,
      ...(opts.ephemeral ? { ephemeral: true } : { autoDeleteInterval: 60 }),
      ttlMinutes: opts.ttlMinutes ?? 120,
    }),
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
    await sandbox.delete(60).catch(() => undefined);
  }
}
