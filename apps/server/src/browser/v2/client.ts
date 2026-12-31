import { Daytona } from "@daytona/sdk-v2";
import { BrowserError } from "../types";

// Browser-only SDK 2.x namespace. Coding Agent keeps @daytona/sdk 0.x and its
// existing DAYTONA_API_URL. SDK 2.x reads DAYTONA_V2_API_URL itself.
export function createBrowserV2Client() {
  const apiKey =
    process.env.DAYTONA_BROWSER_V2_API_KEY?.trim() || process.env.DAYTONA_API_KEY?.trim();
  if (!apiKey)
    throw new BrowserError(
      "invalid_config",
      "A development-project Daytona v2 API key is required.",
    );
  if (process.env.DAYTONA_V2_API_URL) {
    const endpoint = new URL(process.env.DAYTONA_V2_API_URL);
    if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password)
      throw new BrowserError(
        "invalid_config",
        "Daytona v2 requires an HTTPS API endpoint without URL credentials.",
      );
  }
  const root = new Daytona({
    apiKey,
    requestTimeoutSeconds: 20,
    otelEnabled: false,
    events: { enabled: false },
  });
  return { client: root.v2, close: () => root.close() };
}
export function browserV2Failure(error: unknown) {
  const value = error as {
    name?: string;
    status?: number;
    statusCode?: number;
    code?: string;
    message?: string;
  };
  return {
    kind: value?.name ?? "Error",
    status: value?.status ?? value?.statusCode ?? null,
    code: value?.code ?? null,
    detail: String(value?.message ?? "V2 operation failed.")
      .replace(/https?:\/\/\S+/g, "[endpoint]")
      .slice(0, 180),
  };
}
