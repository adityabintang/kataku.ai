import nodemailer from "nodemailer";
import { config, smtpEnabled } from "./config";

export async function sendMail(to: string, subject: string, text: string) {
  if (!smtpEnabled()) {
    console.log(`[mail:console] to=${to} subject=${subject}\n${text}`);
    return;
  }
  const t = nodemailer.createTransport({
    host: config.smtp.host,
    port: config.smtp.port,
    secure: config.smtp.port === 465,
    auth: config.smtp.user ? { user: config.smtp.user, pass: config.smtp.pass } : undefined,
  });
  await t.sendMail({ from: config.smtp.from, to, subject, text });
}
