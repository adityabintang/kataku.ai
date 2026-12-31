import { BrowserError } from "./types";

type Env = Record<string, string | undefined>;
function boolean(env: Env, key: string, fallback: boolean) {
  const value = env[key]?.trim();
  if (!value) return fallback;
  if (value !== "true" && value !== "false")
    throw new BrowserError("invalid_config", `${key} must be true or false.`);
  return value === "true";
}
function integer(env: Env, key: string, fallback: number, min: number, max: number) {
  const raw = env[key]?.trim();
  if (!raw) return fallback;
  if (!/^\d+$/.test(raw)) throw new BrowserError("invalid_config", `${key} must be an integer.`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max)
    throw new BrowserError("invalid_config", `${key} is outside its supported range.`);
  return value;
}
function snapshot(env: Env, key: string, fallback: string) {
  const value = env[key]?.trim() || fallback;
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/.test(value))
    throw new BrowserError("invalid_config", `${key} must be a snapshot name.`);
  return value;
}
export function loadBrowserConfig(env: Env = process.env) {
  // Disabled installations require no browser credentials, snapshot or database changes.
  if (!boolean(env, "BROWSER_ENABLED", false)) return { enabled: false } as const;
  if (
    (env.BROWSER_ENGINE?.trim() || "blood") !== "blood" ||
    (env.BROWSER_FALLBACK_ENGINE?.trim() || "chromium") !== "chromium"
  )
    throw new BrowserError("invalid_config", "Supported routing is Blood with Chromium fallback.");
  return {
    enabled: true,
    engine: "blood",
    fallbackEngine: "chromium",
    fallbackEnabled: boolean(env, "BROWSER_FALLBACK_ENABLED", false),
    lightSnapshot: snapshot(env, "DAYTONA_BROWSER_LIGHT_SNAPSHOT", "kataku-browser-light-sdk2-v6"),
    fullSnapshot: snapshot(env, "DAYTONA_BROWSER_FULL_SNAPSHOT", "kataku-browser-full-sdk2-v6"),
    idleTimeoutSeconds: integer(env, "BROWSER_IDLE_TIMEOUT_SECONDS", 300, 30, 300),
    navigationTimeoutMs: integer(env, "BROWSER_NAVIGATION_TIMEOUT_MS", 30000, 1000, 30000),
    actionTimeoutMs: integer(env, "BROWSER_ACTION_TIMEOUT_MS", 10000, 100, 10000),
    maxTabs: integer(env, "BROWSER_MAX_TABS", 3, 1, 3),
    maxTextChars: integer(env, "BROWSER_MAX_TEXT_CHARS", 8000, 256, 8000),
    maxElements: integer(env, "BROWSER_MAX_ELEMENTS", 60, 1, 60),
    maxLinks: integer(env, "BROWSER_MAX_LINKS", 50, 1, 50),
    screenshotMaxBytes: integer(env, "BROWSER_SCREENSHOT_MAX_BYTES", 5242880, 1024, 5242880),
    screenshotMaxPerRun: integer(env, "BROWSER_SCREENSHOT_MAX_PER_RUN", 10, 1, 10),
    viewport: { width: 1440, height: 900 },
  } as const;
}
export type BrowserConfig = Extract<ReturnType<typeof loadBrowserConfig>, { enabled: true }>;
