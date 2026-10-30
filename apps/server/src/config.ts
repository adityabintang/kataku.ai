export const config = {
  port: Number(process.env.PORT ?? 3001),
  appUrl: process.env.APP_URL ?? "http://localhost:5173",
  publicUrl: process.env.PUBLIC_URL ?? "http://localhost:3001",
  databaseUrl: process.env.DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/kataku",
  encryptionKey: process.env.ENCRYPTION_KEY ?? "",
  sessionSecret: process.env.SESSION_SECRET ?? "dev-secret-change-me",
  github: {
    clientId: process.env.GITHUB_CLIENT_ID ?? "",
    clientSecret: process.env.GITHUB_CLIENT_SECRET ?? "",
    webhookSecret: process.env.GITHUB_WEBHOOK_SECRET ?? "",
    appSlug: process.env.GITHUB_APP_SLUG ?? "",
  },
  smtp: {
    host: process.env.SMTP_HOST ?? "",
    port: Number(process.env.SMTP_PORT ?? 587),
    user: process.env.SMTP_USER ?? "",
    pass: process.env.SMTP_PASS ?? "",
    from: process.env.SMTP_FROM ?? "kataku <no-reply@localhost>",
  },
};
export const smtpEnabled = () => config.smtp.host.length > 0;
