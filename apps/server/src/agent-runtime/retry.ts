export type FailureCode =
  | "rate_limited"
  | "provider_unavailable"
  | "network_timeout"
  | "empty_response"
  | "malformed_response"
  | "context_overflow"
  | "quota_exhausted"
  | "invalid_credentials"
  | "content_refused"
  | "unknown";

export interface ClassifiedFailure {
  code: FailureCode;
  retryable: boolean;
  retryAfterMs?: number;
}

export function classifyProviderFailure(error: unknown): ClassifiedFailure {
  const message = error instanceof Error ? error.message : String(error);
  const retryAfter = message.match(/retry-after[^0-9]*(\d+)/i);
  const retryAfterMs = retryAfter ? Number(retryAfter[1]) * 1_000 : undefined;
  if (/quota|credit|billing|insufficient_quota/i.test(message)) {
    return { code: "quota_exhausted", retryable: false };
  }
  if (/invalid.*(?:api.?key|credential)|unauthorized|forbidden|\b40[13]\b/i.test(message)) {
    return { code: "invalid_credentials", retryable: false };
  }
  if (/ECONNREFUSED|connection refused|unable to connect|fetch failed|ENOTFOUND|EAI_AGAIN|ECONNRESET/i.test(message)) {
    return { code: "provider_unavailable", retryable: true };
  }
  if (/content[_ -]?filter|policy|refus/i.test(message)) {
    return { code: "content_refused", retryable: false };
  }
  if (/context.*(?:long|length|window)|maximum context|token limit/i.test(message)) {
    return { code: "context_overflow", retryable: true };
  }
  if (/rate.?limit|too many requests|\b429\b/i.test(message)) {
    return { code: "rate_limited", retryable: true, retryAfterMs };
  }
  if (/timeout|timed out|abort/i.test(message)) {
    return { code: "network_timeout", retryable: true };
  }
  if (/\b5\d\d\b|unavailable|bad gateway|gateway timeout/i.test(message)) {
    return { code: "provider_unavailable", retryable: true };
  }
  if (/empty response|respons kosong|jawaban kosong/i.test(message)) {
    return { code: "empty_response", retryable: true };
  }
  if (/argumen tool.*(?:valid|lengkap)|tool call.*(?:invalid|incomplete)|JSON/i.test(message)) {
    return { code: "malformed_response", retryable: true };
  }
  return { code: "unknown", retryable: false };
}

const FAST_DELAYS = [2_000, 5_000, 10_000, 30_000, 60_000];

export function retryDelayMs(
  attempt: number,
  options: { retryAfterMs?: number; maxMs?: number; baseMs?: number; random?: () => number } = {},
): number {
  const max = Math.max(1, options.maxMs ?? 900_000);
  if (options.retryAfterMs !== undefined) return Math.min(max, Math.max(1, options.retryAfterMs));
  const scale = Math.max(1, options.baseMs ?? 2_000) / 2_000;
  const base =
    (FAST_DELAYS[Math.min(Math.max(0, attempt), FAST_DELAYS.length - 1)] ?? 60_000) * scale;
  const scheduled = attempt < FAST_DELAYS.length ? base : Math.min(max, base * 2 ** (attempt - 4));
  const random = options.random ?? Math.random;
  const jitter = 0.8 + random() * 0.4;
  return Math.min(max, Math.round(scheduled * jitter));
}
