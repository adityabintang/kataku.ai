import { describe, expect, test } from "bun:test";
import { classifyProviderFailure, retryDelayMs } from "./retry";

describe("provider failure classification", () => {
  test("connection refusal is retryable transport failure rather than content refusal", () => {
    for (const message of ["fetch failed", "Connection refused", "ECONNREFUSED", "Unable to connect"]) {
      expect(classifyProviderFailure(new TypeError(message))).toEqual({
        code: "provider_unavailable", retryable: true,
      });
    }
    expect(classifyProviderFailure("content_filter: refusal")).toEqual({
      code: "content_refused", retryable: false,
    });
  });
  test("does not treat every 429 as exhausted quota", () => {
    expect(classifyProviderFailure(new Error("Provider error 429: rate limit"))).toEqual({
      code: "rate_limited",
      retryable: true,
      retryAfterMs: undefined,
    });
  });

  test("stops for confirmed quota and invalid credentials", () => {
    expect(classifyProviderFailure("insufficient_quota: billing credit exhausted")).toEqual({
      code: "quota_exhausted",
      retryable: false,
    });
    expect(classifyProviderFailure("401 invalid API key")).toEqual({
      code: "invalid_credentials",
      retryable: false,
    });
  });

  test("honors retry-after and deterministic jitter", () => {
    expect(retryDelayMs(0, { retryAfterMs: 12_000 })).toBe(12_000);
    expect(retryDelayMs(0, { random: () => 0.5 })).toBe(2_000);
    expect(retryDelayMs(4, { random: () => 0.5 })).toBe(60_000);
    expect(retryDelayMs(20, { random: () => 0.5, maxMs: 900_000 })).toBe(900_000);
  });
});
