import { afterAll, afterEach, describe, expect, mock, test } from "bun:test";

const fetchMock = mock(() =>
  Promise.resolve(
    new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), {
      headers: { "Content-Type": "application/json" },
    }),
  ),
);
const originalFetch = globalThis.fetch;
globalThis.fetch = fetchMock as unknown as typeof fetch;

const { sendTelegramText, toTelegramMarkdownV2, verifyTelegramWebhookSecret } = await import(
  "./telegram"
);

afterEach(() => {
  fetchMock.mockClear();
});

afterAll(() => {
  globalThis.fetch = originalFetch;
});

describe("Telegram helpers", () => {
  test("verifies webhook secrets without accepting missing or mismatched values", () => {
    expect(verifyTelegramWebhookSecret("secret", "secret")).toBe(true);
    expect(verifyTelegramWebhookSecret("secret", "Secret")).toBe(false);
    expect(verifyTelegramWebhookSecret(undefined, "secret")).toBe(false);
    expect(verifyTelegramWebhookSecret("secret", "short")).toBe(false);
  });

  test("splits long messages into Telegram-sized chunks", async () => {
    await sendTelegramText("bot-token", "123", "a".repeat(4001));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const calls = fetchMock.mock.calls as unknown as Array<[RequestInfo | URL, RequestInit?]>;
    const first = JSON.parse(String(calls[0]?.[1]?.body));
    const second = JSON.parse(String(calls[1]?.[1]?.body));
    expect(first.text).toHaveLength(4000);
    expect(second.text).toHaveLength(1);
  });

  test("converts common Markdown into Telegram MarkdownV2", () => {
    const output = toTelegramMarkdownV2("# Ringkasan\n\n- **Selesai**: `bun test`");
    expect(output).toContain("*Ringkasan*");
    expect(output).toContain("• *Selesai*: `bun test`");
    expect(output).not.toContain("# ");
  });
});
