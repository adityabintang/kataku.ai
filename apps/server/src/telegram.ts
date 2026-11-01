import { createHash, timingSafeEqual } from "node:crypto";
import { decryptSecret, newCode, sha256 } from "./crypto";
import { sql } from "./db";
import { chatWithAgent } from "./engine";
import { normalizeMarkdownAnswer } from "./markdown";

export async function telegramApi(token: string, method: string, body: unknown) {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok)
    throw new Error(`Telegram ${method} failed: ${data.description ?? res.status}`);
  return data.result;
}
export const botTokenHash = (t: string) => createHash("sha256").update(t).digest("hex");

export function verifyTelegramWebhookSecret(expected: unknown, received: string): boolean {
  if (typeof expected !== "string" || expected.length === 0 || received.length !== expected.length)
    return false;
  return timingSafeEqual(Buffer.from(received), Buffer.from(expected));
}

export async function handleTelegramUpdate(channel: any, update: any) {
  const token = decryptSecret(channel.credentials_encrypted);
  const msg = update.message ?? update.edited_message;
  if (!msg?.from?.id || !msg.chat?.id) return;
  const chatId = msg.chat.id;
  const externalId = String(msg.from.id);
  const text: string = msg.text ?? "";
  const send = (t: string) => sendTelegramText(token, chatId, t);

  // Running proactive/new-message interrupt semantics handled in engine via /stop
  const cu = (
    await sql<
      any[]
    >`SELECT * FROM channel_users WHERE channel_id=${channel.id} AND external_user_id=${externalId} LIMIT 1`
  )[0];

  if (!cu) {
    const code = newCode();
    // Pairing requires a kataku.ai account: pending row cannot be created without user_id (NOT NULL).
    // Store pending attempt in channel config is avoided; instruct user to sign up & link from dashboard.
    // We create no channel_user yet; dashboard linking flow binds external id to account, then owner approves.
    await send(
      `Halo! Untuk memakai bot ini kamu perlu akun kataku.ai.\n1) Daftar/login di dashboard kataku.ai\n2) Di pengaturan channel agent, tautkan Telegram ID kamu: ${externalId}\n3) Minta pemilik agent menyetujui pairing.\nKode verifikasi sesi ini: ${code} (tidak menggantikan penautan akun di dashboard)`,
    );
    return;
  }
  if (cu.status === "pending" && cu.expires_at && new Date(cu.expires_at) <= new Date()) {
    await send("Pairing ini sudah kedaluwarsa. Tautkan ulang Telegram ID kamu dari dashboard.");
    return;
  }
  if (cu.status === "pending") {
    await send("Pairing kamu masih menunggu persetujuan pemilik agent di dashboard.");
    return;
  }
  if (cu.status === "revoked") {
    await send("Akses kamu ke agent ini telah dicabut.");
    return;
  }
  if (cu.status !== "allowed") return;

  const agent = (await sql<any[]>`SELECT * FROM agents WHERE id=${channel.agent_id} LIMIT 1`)[0];
  if (!agent) return;
  // Channel role does NOT derive from org role (PRD 8.7)
  const result = await chatWithAgent({
    orgId: channel.organization_id,
    userId: cu.user_id,
    agent,
    content: text,
    source: "telegram",
    channelRole: cu.role,
    channelId: channel.id,
  });
  await send(result.message.content);
}

export async function deliverProactive(channel: any, externalChatId: string, text: string) {
  const token = decryptSecret(channel.credentials_encrypted);
  return sendTelegramText(token, externalChatId, text);
}
export { sha256 };

export async function sendTelegramText(token: string, chatId: string | number, text: string) {
  const markdown = toTelegramMarkdownV2(normalizeMarkdownAnswer(text));
  const chunks = markdown.match(/[\s\S]{1,4000}/g) ?? [""];
  for (const chunk of chunks) {
    try {
      await telegramApi(token, "sendMessage", {
        chat_id: chatId,
        text: chunk,
        parse_mode: "MarkdownV2",
      });
    } catch (error) {
      if (!(error instanceof Error) || !error.message.includes("can't parse entities")) throw error;
      await telegramApi(token, "sendMessage", { chat_id: chatId, text: stripTelegramMarkdown(chunk) });
    }
  }
}

const TELEGRAM_V2_SPECIALS = /[\\_*[\]()~`>#+\-=|{}.!]/g;

function escapeTelegramText(value: string) {
  return value.replace(TELEGRAM_V2_SPECIALS, "\\$&");
}

function escapeTelegramCode(value: string) {
  return value.replace(/[`\\]/g, "\\$&");
}

export function toTelegramMarkdownV2(input: string): string {
  const lines = input.split("\n");
  let inCode = false;
  return lines
    .map((line) => {
      if (line.trimStart().startsWith("```")) {
        inCode = !inCode;
        return line.trimStart();
      }
      if (inCode) return escapeTelegramCode(line);

      const heading = /^(?:#{1,6})\s+(.+)$/.exec(line);
      if (heading) return `*${escapeTelegramInline(heading[1]!)}*`;

      const bullet = /^\s*[-*+]\s+(.+)$/.exec(line);
      if (bullet) return `• ${escapeTelegramInline(bullet[1]!)}`;

      const ordered = /^\s*(\d+)[.)]\s+(.+)$/.exec(line);
      if (ordered) return `${ordered[1]}\\. ${escapeTelegramInline(ordered[2]!)}`;

      return escapeTelegramInline(line);
    })
    .join("\n");
}

function escapeTelegramInline(value: string) {
  const placeholders: string[] = [];
  const protectedValue = value
    .replace(/`([^`\n]+)`/g, (_, code: string) => {
      placeholders.push(`\`${escapeTelegramCode(code)}\``);
      return `\u0000${placeholders.length - 1}\u0000`;
    })
    .replace(/\*\*([^*\n]+)\*\*/g, (_, bold: string) => {
      placeholders.push(`*${escapeTelegramText(bold)}*`);
      return `\u0000${placeholders.length - 1}\u0000`;
    })
    .replace(/\[([^\]\n]+)\]\(([^)\n]+)\)/g, (_, label: string, url: string) => {
      placeholders.push(`[${escapeTelegramText(label)}](${url.replace(/[\\)]/g, "\\$&")})`);
      return `\u0000${placeholders.length - 1}\u0000`;
    });
  return escapeTelegramText(protectedValue).replace(/\u0000(\d+)\u0000/g, (_, index: string) => placeholders[Number(index)]!);
}

function stripTelegramMarkdown(value: string) {
  return value
    .replace(/^```[^\n]*\n?/gm, "")
    .replace(/```$/gm, "")
    .replace(/\*\*?|__?/g, "")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/^\s*[-*+]\s+/gm, "• ")
    .replace(/^\s*\d+[.)]\s+/gm, "")
    .replace(/\\([\\_*[\]()~`>#+\-=|{}.!])/g, "$1");
}
