import { createHash } from "node:crypto";
import { decryptSecret, newCode, sha256 } from "./crypto";
import { sql } from "./db";
import { chatWithAgent } from "./engine";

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

export async function handleTelegramUpdate(channel: any, update: any) {
  const token = decryptSecret(channel.credentials_encrypted);
  const msg = update.message ?? update.edited_message;
  if (!msg?.from?.id || !msg.chat?.id) return;
  const chatId = msg.chat.id;
  const externalId = String(msg.from.id);
  const text: string = msg.text ?? "";
  const send = (t: string) =>
    telegramApi(token, "sendMessage", { chat_id: chatId, text: t.slice(0, 4000) });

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
  return telegramApi(token, "sendMessage", { chat_id: externalChatId, text: text.slice(0, 4000) });
}
export { sha256 };
