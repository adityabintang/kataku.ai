import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { cors } from "hono/cors";
import { streamSSE } from "hono/streaming";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { agentRuntimeConfig } from "./agent-runtime/config";
import { inlineAgentWorker } from "./agent-runtime/inline";
import { startLiveEvaluation } from "./agent-runtime/quality/live-eval";
import { agentQuality, settingsSchema } from "./agent-runtime/quality/settings";
import { runtimeQueue } from "./agent-runtime/quality/observe";
import { qualityConfig } from "./agent-runtime/quality/export";
import { qualityControl, stopQuality } from "./agent-runtime/quality/control";
import { ActiveRunConflictError, RunCancelledError, RunRetryScheduledError, enqueuePersistentRun, patchReviewRequired, resumeRun, requestStop, requestAgentStop, skipClarification, supersededFailure } from "./agent-runtime/queue";
import { generateApiKey, parseApiKeyScopes, requireApiKey, requireScope } from "./api-key";
import { artifactRoutes } from "./artifact-routes";
import { browserRoutes } from "./browser/routes";
import { ArtifactError, artifactReferenceLimit, loadArtifactReferences, loadMessageArtifacts } from "./artifacts";
import {
  activeLeaf,
  activePath,
  busyMessage,
  waitForStoppingRun,
  conversationBusy,
  latestLeaf,
  setActiveLeaf,
  treeNodes,
  versionsFor,
  visibleRuns,
} from "./branches";
import { getOwnedAgent, isOrgOwner, requireAuth, requireOrg } from "./auth";
import { decideCoding,stopApproval,recoverConversationApprovals } from "./coding/approval";
import { isManagedApproval } from "./coding/approval-scope";
import { expireApprovalReviews } from "./coding/approval-expiry";
import { projectRoutes } from "./coding/project-routes";
import { config, smtpEnabled } from "./config";
import { decryptSecret, encryptSecret, randomToken, sha256 } from "./crypto";
import { sql, withTenant } from "./db";
import { chatWithAgent, isRunning, mapAgent, mapMessage, stopRun } from "./engine";
import { contextWindowFor, supportedReasoningEfforts, type ReasoningEffort } from "./llm";
import { normalizeMarkdownAnswer } from "./markdown";
import { sendMail } from "./mailer";
import {
  authorizeUrl,
  createState,
  deleteConnection,
  exchangeCode,
  fetchViewer,
  GithubError,
  getConnection,
  githubEnabled,
  installUrl,
  isRepoName,
  listBranches,
  listRepos,
  revokeGrant,
  saveConnection,
  verifyState,
} from "./github";
import { handleMcpMessage, isNotification } from "./mcp";
import {
  addMemory,
  deleteMemory,
  getMemory,
  listMemory,
  mapMemoryEntryExternal,
  searchMemory,
  setMemoryPinned,
  validateMemoryContent,
} from "./memory";
import { startScheduler } from "./scheduler";
import { runShellCommand } from "./shell-tool";
import { listAgentSkills, mapSkill } from "./skills";
import {
  botTokenHash,
  handleTelegramUpdate,
  telegramApi,
  verifyTelegramWebhookSecret,
} from "./telegram";

const app = new Hono();
app.use(
  "*",
  cors({
    origin: config.appUrl,
    credentials: true,
    allowHeaders: ["Content-Type", "Authorization", "X-Organization-Id", "X-Api-Key", "Idempotency-Key"],
    allowMethods: ["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
  }),
);
app.get("/health", (c) => c.json({ ok: true, smtpEnabled: smtpEnabled() }));
app.get("/api/agent-quality/evaluations",requireAuth,requireOrg,async c=>{
 const rows=await withTenant(c.get("orgId"),c.get("user").id,db=>db`SELECT e.* FROM agent_quality_evaluations e
 WHERE e.organization_id=${c.get("orgId")} AND e.user_id=${c.get("user").id}
 ORDER BY e.created_at DESC LIMIT 100`);
 return c.json({evaluations:rows});
});

const parse = (s: z.ZodType<any>, b: unknown) => {
  const r = s.safeParse(b);
  return r.success ? r.data : null;
};
const bad = (c: any, msg = "Invalid request") => c.json({ error: msg }, 400);

async function createSession(c: any, userId: string) {
  const token = randomToken();
  await sql`INSERT INTO sessions (user_id, token_hash, expires_at) VALUES (${userId}, ${sha256(token)}, now() + interval '30 days')`;
  setCookie(c, "kataku_session", token, {
    httpOnly: true,
    sameSite: "Lax",
    path: "/",
    maxAge: 60 * 60 * 24 * 30,
  });
  return token;
}
async function ensurePersonalOrg(user: any) {
  const existing =
    await sql`SELECT organization_id FROM organization_members WHERE user_id=${user.id} LIMIT 1`;
  if (existing.length) return;
  const org = await sql<
    any[]
  >`INSERT INTO organizations (name) VALUES (${(user.name || user.email.split("@")[0]) + "'s workspace"}) RETURNING *`;
  await sql`INSERT INTO organization_members (organization_id, user_id, role) VALUES (${org[0].id}, ${user.id}, 'owner')`;
  return org[0];
}

// ---------- Auth ----------
app.post("/api/auth/register", async (c) => {
  const b = parse(
    z.object({
      email: z.string().email(),
      password: z.string().min(8),
      name: z.string().optional(),
    }),
    await c.req.json().catch(() => null),
  );
  if (!b) return bad(c);
  const email = b.email.toLowerCase();
  const exists = await sql`SELECT id FROM users WHERE email=${email}`;
  if (exists.length) return c.json({ error: "Email already registered" }, 409);
  const hash = await Bun.password.hash(b.password);
  const verified = !smtpEnabled();
  const u = await sql<
    any[]
  >`INSERT INTO users (email, name, password_hash, email_verified_at) VALUES (${email}, ${b.name ?? null}, ${hash}, ${verified ? new Date().toISOString() : null}) RETURNING *`;
  await sql`INSERT INTO auth_identities (user_id, provider, provider_user_id) VALUES (${u[0].id}, 'email', ${email})`;
  await ensurePersonalOrg(u[0]);
  if (smtpEnabled()) {
    const token = randomToken();
    await sql`INSERT INTO email_tokens (user_id, kind, token_hash, expires_at) VALUES (${u[0].id}, 'verify', ${sha256(token)}, now() + interval '1 day')`;
    await sendMail(
      email,
      "Verify your kataku.ai account",
      `Verify: ${config.appUrl}/verify-email?token=${token}`,
    );
    return c.json({ user: { id: u[0].id, email }, needsVerification: true });
  }
  await createSession(c, u[0].id);
  return c.json({ user: { id: u[0].id, email, name: u[0].name }, needsVerification: false });
});
app.post("/api/auth/verify-email", async (c) => {
  const b = parse(z.object({ token: z.string() }), await c.req.json().catch(() => null));
  if (!b) return bad(c);
  const rows = await sql<
    any[]
  >`UPDATE email_tokens SET used_at=now() WHERE token_hash=${sha256(b.token)} AND kind='verify' AND used_at IS NULL AND expires_at>now() RETURNING user_id`;
  if (!rows[0]) return c.json({ error: "Invalid or expired token" }, 400);
  await sql`UPDATE users SET email_verified_at=now() WHERE id=${rows[0].user_id}`;
  return c.json({ ok: true });
});
app.post("/api/auth/login", async (c) => {
  const b = parse(
    z.object({ email: z.string().email(), password: z.string() }),
    await c.req.json().catch(() => null),
  );
  if (!b) return bad(c);
  const rows = await sql<any[]>`SELECT * FROM users WHERE email=${b.email.toLowerCase()} LIMIT 1`;
  const u = rows[0];
  if (!u?.password_hash || !(await Bun.password.verify(b.password, u.password_hash)))
    return c.json({ error: "Invalid credentials" }, 401);
  if (smtpEnabled() && !u.email_verified_at) return c.json({ error: "Email not verified" }, 403);
  await createSession(c, u.id);
  return c.json({ user: { id: u.id, email: u.email, name: u.name } });
});
app.post("/api/auth/logout", async (c) => {
  deleteCookie(c, "kataku_session", { path: "/" });
  return c.json({ ok: true });
});
app.post("/api/auth/forgot-password", async (c) => {
  if (!smtpEnabled()) return c.json({ error: "Password reset requires SMTP" }, 400);
  const b = parse(z.object({ email: z.string().email() }), await c.req.json().catch(() => null));
  if (!b) return bad(c);
  const rows = await sql<any[]>`SELECT id FROM users WHERE email=${b.email.toLowerCase()}`;
  if (rows[0]) {
    const token = randomToken();
    await sql`INSERT INTO email_tokens (user_id, kind, token_hash, expires_at) VALUES (${rows[0].id}, 'reset', ${sha256(token)}, now() + interval '1 hour')`;
    await sendMail(
      b.email,
      "Reset your kataku.ai password",
      `Reset: ${config.appUrl}/reset-password?token=${token}`,
    );
  }
  return c.json({ ok: true });
});
app.post("/api/auth/reset-password", async (c) => {
  const b = parse(
    z.object({ token: z.string(), password: z.string().min(8) }),
    await c.req.json().catch(() => null),
  );
  if (!b) return bad(c);
  const rows = await sql<
    any[]
  >`UPDATE email_tokens SET used_at=now() WHERE token_hash=${sha256(b.token)} AND kind='reset' AND used_at IS NULL AND expires_at>now() RETURNING user_id`;
  if (!rows[0]) return c.json({ error: "Invalid or expired token" }, 400);
  await sql`UPDATE users SET password_hash=${await Bun.password.hash(b.password)} WHERE id=${rows[0].user_id}`;
  return c.json({ ok: true });
});
app.get("/api/auth/oauth/github", (c) => {
  if (!config.github.clientId || !config.github.clientSecret)
    return c.json({ error: "GitHub OAuth is not configured" }, 503);
  const state = randomToken(32);
  setCookie(c, "github_oauth_state", state, {
    httpOnly: true,
    sameSite: "Lax",
    secure: config.publicUrl.startsWith("https://"),
    path: "/",
    maxAge: 600,
  });
  const params = new URLSearchParams({
    client_id: config.github.clientId,
    redirect_uri: `${config.publicUrl}/api/auth/oauth/github/callback`,
    scope: "read:user user:email",
    state,
  });
  return c.redirect(`https://github.com/login/oauth/authorize?${params}`);
});
app.get("/api/auth/oauth/github/callback", async (c) => {
  if (!config.github.clientId || !config.github.clientSecret)
    return c.json({ error: "GitHub OAuth is not configured" }, 503);
  const state = c.req.query("state");
  const savedState = getCookie(c, "github_oauth_state");
  if (!state || !savedState || state !== savedState)
    return c.json({ error: "Invalid OAuth state" }, 400);
  deleteCookie(c, "github_oauth_state", { path: "/" });
  const code = c.req.query("code");
  if (!code) return c.json({ error: "GitHub authorization was cancelled" }, 400);

  const tokenResponse = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({
      client_id: config.github.clientId,
      client_secret: config.github.clientSecret,
      code,
      redirect_uri: `${config.publicUrl}/api/auth/oauth/github/callback`,
    }),
  });
  const token = (await tokenResponse.json()) as { access_token?: string; error?: string };
  if (!tokenResponse.ok || !token.access_token)
    return c.json({ error: token.error ?? "GitHub token exchange failed" }, 502);

  const githubResponse = await fetch("https://api.github.com/user", {
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token.access_token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "kataku.ai",
    },
  });
  const githubUser = (await githubResponse.json()) as {
    id?: number;
    login?: string;
    name?: string | null;
    email?: string | null;
  };
  if (!githubResponse.ok || !githubUser.id)
    return c.json({ error: "Unable to read GitHub profile" }, 502);

  let email = githubUser.email;
  if (!email) {
    const emailsResponse = await fetch("https://api.github.com/user/emails", {
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token.access_token}`,
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "kataku.ai",
      },
    });
    const emails = (await emailsResponse.json()) as { email: string; primary: boolean; verified: boolean }[];
    email = emails.find((item) => item.primary && item.verified)?.email ?? null;
  }
  if (!email) return c.json({ error: "Your GitHub account has no verified email" }, 400);

  const identity = await sql<any[]>`
    SELECT u.* FROM auth_identities i JOIN users u ON u.id=i.user_id
    WHERE i.provider='github' AND i.provider_user_id=${String(githubUser.id)} LIMIT 1`;
  let user = identity[0];
  if (!user) {
    const existing = await sql<any[]>`SELECT * FROM users WHERE email=${email.toLowerCase()} LIMIT 1`;
    user = existing[0];
    if (!user) {
      const created = await sql<any[]>`
        INSERT INTO users (email, name, email_verified_at)
        VALUES (${email.toLowerCase()}, ${githubUser.name ?? githubUser.login ?? null}, now())
        RETURNING *`;
      user = created[0];
      await ensurePersonalOrg(user);
    }
    await sql`
      INSERT INTO auth_identities (user_id, provider, provider_user_id)
      VALUES (${user.id}, 'github', ${String(githubUser.id)})
      ON CONFLICT (provider, provider_user_id) DO NOTHING`;
  }
  await createSession(c, user.id);
  return c.redirect(config.appUrl);
});
app.get("/api/me", requireAuth, (c) => c.json({ user: c.get("user") }));

// ---------- Organizations & invitations ----------
app.get("/api/organizations", requireAuth, async (c) => {
  const u = c.get("user");
  const rows = await sql<
    any[]
  >`SELECT o.id, o.name, o.created_at, m.role FROM organizations o JOIN organization_members m ON m.organization_id=o.id WHERE m.user_id=${u.id} ORDER BY o.created_at`;
  return c.json({
    organizations: rows.map((r) => ({
      id: r.id,
      name: r.name,
      createdAt: r.created_at,
      role: r.role,
    })),
  });
});
app.post("/api/organizations", requireAuth, async (c) => {
  const b = parse(z.object({ name: z.string().min(1) }), await c.req.json().catch(() => null));
  if (!b) return bad(c);
  const u = c.get("user");
  const org = await sql<any[]>`INSERT INTO organizations (name) VALUES (${b.name}) RETURNING *`;
  await sql`INSERT INTO organization_members (organization_id, user_id, role) VALUES (${org[0].id}, ${u.id}, 'owner')`;
  return c.json({ organization: { id: org[0].id, name: org[0].name, role: "owner" } });
});
app.get("/api/organizations/:id/members", requireAuth, requireOrg, async (c) => {
  const orgId = c.get("orgId");
  const rows = await sql<
    any[]
  >`SELECT u.id, u.email, u.name, m.role FROM organization_members m JOIN users u ON u.id=m.user_id WHERE m.organization_id=${orgId}`;
  return c.json({ members: rows });
});
app.get("/api/organizations/:id/invitations", requireAuth, requireOrg, async (c) => {
  await sql`UPDATE organization_invitations SET status='expired' WHERE status='pending' AND expires_at<=now()`;
  const rows = await sql<
    any[]
  >`SELECT * FROM organization_invitations WHERE organization_id=${c.get("orgId")} ORDER BY created_at DESC`;
  return c.json({
    invitations: rows.map((r) => ({
      id: r.id,
      organizationId: r.organization_id,
      email: r.email,
      role: r.role,
      status: r.status,
      expiresAt: r.expires_at,
      createdAt: r.created_at,
    })),
  });
});
app.post("/api/organizations/:id/invitations", requireAuth, requireOrg, async (c) => {
  const u = c.get("user");
  const orgId = c.get("orgId");
  if (!(await isOrgOwner(u.id, orgId))) return c.json({ error: "Owner only" }, 403);
  const b = parse(z.object({ email: z.string().email() }), await c.req.json().catch(() => null));
  if (!b) return bad(c);
  const token = randomToken();
  const inv = await sql<
    any[]
  >`INSERT INTO organization_invitations (organization_id, email, token_hash, invited_by_user_id, expires_at) VALUES (${orgId}, ${b.email.toLowerCase()}, ${sha256(token)}, ${u.id}, now() + interval '1 day') RETURNING *`;
  await sendMail(
    b.email.toLowerCase(),
    "You are invited to kataku.ai",
    `Accept within 1 day: ${config.appUrl}/accept-invitation?token=${token}`,
  );
  return c.json({
    invitation: {
      id: inv[0].id,
      email: inv[0].email,
      status: inv[0].status,
      expiresAt: inv[0].expires_at,
    },
  });
});
app.delete("/api/organizations/:id/invitations/:invId", requireAuth, requireOrg, async (c) => {
  const u = c.get("user");
  const orgId = c.get("orgId");
  if (!(await isOrgOwner(u.id, orgId))) return c.json({ error: "Owner only" }, 403);
  await sql`UPDATE organization_invitations SET status='revoked' WHERE id=${c.req.param("invId")!} AND organization_id=${orgId} AND status='pending'`;
  return c.json({ ok: true });
});
app.post("/api/invitations/accept", requireAuth, async (c) => {
  const b = parse(z.object({ token: z.string() }), await c.req.json().catch(() => null));
  if (!b) return bad(c);
  const u = c.get("user");
  const rows = await sql<
    any[]
  >`SELECT * FROM organization_invitations WHERE token_hash=${sha256(b.token)} LIMIT 1`;
  const inv = rows[0];
  if (!inv || inv.status !== "pending") return c.json({ error: "Invalid invitation" }, 400);
  if (new Date(inv.expires_at) <= new Date()) {
    await sql`UPDATE organization_invitations SET status='expired' WHERE id=${inv.id}`;
    return c.json({ error: "Invitation expired (1 day)" }, 400);
  }
  if (inv.email.toLowerCase() !== u.email.toLowerCase())
    return c.json(
      { error: "Invitation is for a different email. Sign up/login with the invited email." },
      403,
    );
  await sql`INSERT INTO organization_members (organization_id, user_id, role) VALUES (${inv.organization_id}, ${u.id}, 'member') ON CONFLICT (organization_id, user_id) DO NOTHING`;
  await sql`UPDATE organization_invitations SET status='accepted' WHERE id=${inv.id}`;
  return c.json({ ok: true, organizationId: inv.organization_id });
});

// ---------- Agents (private per owner) ----------
app.get("/api/agents", requireAuth, requireOrg, async (c) => {
  const u = c.get("user");
  const rows = await sql<
    any[]
  >`SELECT * FROM agents WHERE organization_id=${c.get("orgId")} AND owner_user_id=${u.id} ORDER BY created_at`;
  return c.json({ agents: rows.map(mapAgent) });
});
app.post("/api/agents", requireAuth, requireOrg, async (c) => {
  const b = parse(
    z.object({
      name: z.string().min(1),
      avatar: z.string().optional(),
      systemPrompt: z.string().optional(),
      modelConfig: z
        .object({
          provider: z.string(),
          providerName: z.string().optional(),
          model: z.string(),
          baseUrl: z.string().optional(),
          codingTools: z.boolean().default(false),
        })
        .optional(),
    }),
    await c.req.json().catch(() => null),
  );
  if (!b) return bad(c);
  const u = c.get("user");
  const modelConfig = b.modelConfig ?? {
    provider: "custom",
    providerName: "",
    model: "",
    baseUrl: "",
    codingTools: false,
  };
  const r = await sql<
    any[]
  >`INSERT INTO agents (organization_id, owner_user_id, name, avatar, system_prompt, model_config) VALUES (${c.get("orgId")}, ${u.id}, ${b.name}, ${b.avatar ?? null}, ${b.systemPrompt ?? "You are a helpful assistant."}, ${sql.json(modelConfig)}) RETURNING *`;
  return c.json({ agent: mapAgent(r[0]) });
});
app.get("/api/agents/:id/quality", requireAuth, requireOrg, async (c) => {
  const agent = await getOwnedAgent(c.get("user").id, c.get("orgId"), c.req.param("id")!);
  if (!agent) return c.json({ error: "Agent tidak ditemukan" }, 404);
  const traceAvailable = !!runtimeQueue && qualityConfig(process.env).tenant === agent.organization_id;
  const protectAvailable = process.env.NODE_ENV !== "production";
  const enforceAvailable = protectAvailable && !!process.env.KATAKU_PROTECT_RULES?.trim();
  return c.json({ settings: agentQuality(agent.quality_settings), traceAvailable, protectAvailable, enforceAvailable });
});
app.put("/api/agents/:id/quality", requireAuth, requireOrg, async (c) => {
  const settings = settingsSchema.safeParse(await c.req.json().catch(() => null));
  if (!settings.success) return c.json({ error: "Pengaturan kualitas tidak valid." }, 400);
  const [agent] = await sql`UPDATE agents SET quality_settings=${sql.json(settings.data)}
    WHERE id=${c.req.param("id")!} AND organization_id=${c.get("orgId")} AND owner_user_id=${c.get("user").id}
    RETURNING quality_settings`;
  if (!agent) return c.json({ error: "Agent tidak ditemukan" }, 404);
  return c.json({ settings: agent.quality_settings });
});
app.patch("/api/agents/:id", requireAuth, requireOrg, async (c) => {
  const u = c.get("user");
  const agent = await getOwnedAgent(u.id, c.get("orgId"), c.req.param("id")!);
  if (!agent) return c.json({ error: "Agent not found" }, 404);
  const b = parse(
    z.object({
      name: z.string().min(1).optional(),
      avatar: z.string().optional(),
      systemPrompt: z.string().optional(),
      modelConfig: z
        .object({
          provider: z.string(),
          providerName: z.string().optional(),
          model: z.string(),
          baseUrl: z.string().optional(),
          codingTools: z.boolean().default(false),
        })
        .optional(),
    }),
    await c.req.json().catch(() => null),
  );
  if (!b) return bad(c);
  const r = await sql<
    any[]
  >`UPDATE agents SET name=${b.name ?? agent.name}, avatar=${b.avatar ?? agent.avatar}, system_prompt=${b.systemPrompt ?? agent.system_prompt}, model_config=${sql.json(b.modelConfig ?? agent.model_config)} WHERE id=${agent.id} RETURNING *`;
  return c.json({ agent: mapAgent(r[0]) });
});
app.delete("/api/agents/:id", requireAuth, requireOrg, async (c) => {
  const u = c.get("user");
  const agent = await getOwnedAgent(u.id, c.get("orgId"), c.req.param("id")!);
  if (!agent) return c.json({ error: "Agent not found" }, 404);
  await sql`DELETE FROM agents WHERE id=${agent.id}`;
  return c.json({ ok: true });
});

// ---------- LLM credentials BYOK (encrypted) ----------
app.put("/api/agents/:id/credentials", requireAuth, requireOrg, async (c) => {
  const u = c.get("user");
  const agent = await getOwnedAgent(u.id, c.get("orgId"), c.req.param("id")!);
  if (!agent) return c.json({ error: "Agent not found" }, 404);
  const b = parse(
    z.object({
      provider: z.string(),
      apiKey: z.string().min(1),
      scope: z.enum(["organization", "agent"]).default("organization"),
    }),
    await c.req.json().catch(() => null),
  );
  if (!b) return bad(c);
  await sql`INSERT INTO llm_credentials (organization_id, agent_id, provider, encrypted_key) VALUES (${c.get("orgId")}, ${b.scope === "agent" ? agent.id : null}, ${b.provider}, ${encryptSecret(b.apiKey)}) ON CONFLICT (organization_id, agent_id, provider) DO UPDATE SET encrypted_key=EXCLUDED.encrypted_key`;
  return c.json({ ok: true });
});

app.get("/api/agents/:id/models", requireAuth, requireOrg, async (c) => {
  const u = c.get("user");
  const agent = await getOwnedAgent(u.id, c.get("orgId"), c.req.param("id")!);
  if (!agent) return c.json({ error: "Agent not found" }, 404);
  const cfg = agent.model_config ?? {};
  const baseUrl = String(cfg.baseUrl ?? "").replace(/\/+$/, "");
  const configuredModel = String(cfg.model ?? "").trim();
  const configuredList = configuredModel ? [configuredModel] : [];
  if (!baseUrl) return c.json({ models: configuredList, connected: false, catalogAvailable: false });
  const rows = await sql<
    any[]
  >`SELECT encrypted_key FROM llm_credentials WHERE organization_id=${c.get("orgId")} AND provider=${cfg.provider ?? "custom"} AND (agent_id=${agent.id} OR agent_id IS NULL) ORDER BY agent_id NULLS LAST LIMIT 1`;
  if (!rows[0]) return c.json({ models: configuredList, connected: false, catalogAvailable: false });
  let apiKey: string;
  try {
    apiKey = decryptSecret(rows[0].encrypted_key);
  } catch {
    return c.json(
      { error: "Kunci API tersimpan tidak bisa dibaca. Simpan ulang provider di Pengaturan." },
      502,
    );
  }
  try {
    const res = await fetch(`${baseUrl}/models`, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      if (res.status === 405 || res.status === 404) {
        return c.json({ models: configuredList, connected: true, catalogAvailable: false });
      }
      if (res.status === 401 || res.status === 403) {
        return c.json(
          {
            error:
              "Kunci API ditolak provider. Periksa kunci API di Pengaturan, token harus punya izin membaca daftar model.",
          },
          502,
        );
      }
      return c.json(
        {
          error: `Provider menolak daftar model (${res.status}). Periksa URL dan kunci API di Pengaturan.`,
        },
        502,
      );
    }
    const data: any = await res.json().catch(() => null);
    const list = Array.isArray(data?.data) ? data.data : Array.isArray(data) ? data : [];
    const ids: string[] = list.map((m: any) => (typeof m === "string" ? m : String(m?.id ?? "")));
    const models = [...new Set(ids.filter(Boolean))].sort((a: string, b: string) =>
      a.localeCompare(b),
    );
    const merged =
      configuredModel && !models.includes(configuredModel)
        ? [configuredModel, ...models]
        : models;
    return c.json({ models: merged, connected: true, catalogAvailable: models.length > 0 });
  } catch {
    return c.json(
      {
        error:
          "Tidak bisa menghubungi provider. Periksa URL provider di Pengaturan, lalu coba lagi.",
      },
      502,
    );
  }
});

// ---------- Skills / memory / tasks ----------
app.get("/api/agents/:id/skills", requireAuth, requireOrg, async (c) => {
  const u = c.get("user");
  const agent = await getOwnedAgent(u.id, c.get("orgId"), c.req.param("id")!);
  if (!agent) return c.json({ error: "Agent not found" }, 404);
  const rows = await listAgentSkills(agent.id);
  return c.json({ skills: rows.map(mapSkill) });
});
app.post("/api/agents/:id/skills", requireAuth, requireOrg, async (c) => {
  const u = c.get("user");
  const agent = await getOwnedAgent(u.id, c.get("orgId"), c.req.param("id")!);
  if (!agent) return c.json({ error: "Agent not found" }, 404);
  const b = parse(
    z.object({
      name: z.string().min(1),
      description: z.string().max(500).optional().default(""),
      instructions: z.string().min(1),
      enabled: z.boolean().optional(),
      source: z.string().max(40).optional(),
    }),
    await c.req.json().catch(() => null),
  );
  if (!b) return bad(c);
  const s = await sql<
    any[]
  >`INSERT INTO skills (name, description, instructions, enabled, source) VALUES (${b.name.toLowerCase().replace(/\s+/g, "-")}, ${b.description ?? ""}, ${b.instructions}, ${b.enabled ?? true}, ${b.source ?? "user"}) RETURNING *`;
  await sql`INSERT INTO agent_skills (agent_id, skill_id) VALUES (${agent.id}, ${s[0].id}) ON CONFLICT DO NOTHING`;
  return c.json({
    skill: { id: s[0].id, name: s[0].name, description: s[0].description, instructions: s[0].instructions },
  });
});
app.patch("/api/agents/:id/skills/:skillId", requireAuth, requireOrg, async (c) => {
  const u = c.get("user");
  const agent = await getOwnedAgent(u.id, c.get("orgId"), c.req.param("id")!);
  if (!agent) return c.json({ error: "Agent not found" }, 404);
  const skillId = c.req.param("skillId")!;
  const assigned = await sql<
    any[]
  >`SELECT 1 FROM agent_skills WHERE agent_id=${agent.id} AND skill_id=${skillId} LIMIT 1`;
  if (!assigned[0]) return c.json({ error: "Skill not found" }, 404);
  const b = parse(
    z.object({
      name: z.string().min(1).optional(),
      description: z.string().max(500).optional(),
      instructions: z.string().min(1).optional(),
      enabled: z.boolean().optional(),
    }),
    await c.req.json().catch(() => null),
  );
  if (!b) return bad(c);
  const rows = await sql<any[]>`
    UPDATE skills SET
      name=COALESCE(${b.name?.toLowerCase().replace(/\s+/g, "-") ?? null}, name),
      description=COALESCE(${b.description ?? null}, description),
      instructions=COALESCE(${b.instructions ?? null}, instructions),
      enabled=COALESCE(${b.enabled ?? null}, enabled)
    WHERE id=${skillId} RETURNING *`;
  return c.json({
    skill: {
      id: rows[0].id,
      name: rows[0].name,
      description: rows[0].description,
      instructions: rows[0].instructions,
    },
  });
});
app.delete("/api/agents/:id/skills/:skillId", requireAuth, requireOrg, async (c) => {
  const u = c.get("user");
  const agent = await getOwnedAgent(u.id, c.get("orgId"), c.req.param("id")!);
  if (!agent) return c.json({ error: "Agent not found" }, 404);
  const skillId = c.req.param("skillId")!;
  const del = await sql`
    DELETE FROM skills WHERE id=${skillId}
    AND id IN (SELECT skill_id FROM agent_skills WHERE agent_id=${agent.id})
    RETURNING id`;
  return c.json({ deleted: del.length > 0 });
});
app.get("/api/agents/:id/memory", requireAuth, requireOrg, async (c) => {
  const u = c.get("user");
  const agent = await getOwnedAgent(u.id, c.get("orgId"), c.req.param("id")!);
  if (!agent) return c.json({ error: "Agent not found" }, 404);
  const rows = await listMemory(
    { organizationId: c.get("orgId"), agentId: agent.id, userId: u.id },
    100,
  );
  return c.json({
    memory: rows.map((r) => ({
      id: r.id,
      content: r.content,
      pinned: r.pinned ?? false,
      createdAt: r.created_at,
    })),
  });
});
app.post("/api/agents/:id/memory", requireAuth, requireOrg, async (c) => {
  const u = c.get("user");
  const agent = await getOwnedAgent(u.id, c.get("orgId"), c.req.param("id")!);
  if (!agent) return c.json({ error: "Agent not found" }, 404);
  const b = parse(
    z.object({ content: z.string().min(1).max(10000) }),
    await c.req.json().catch(() => null),
  );
  if (!b) return bad(c);
  const content = validateMemoryContent(b.content);
  if (!content) return bad(c, "Content must be 1-10000 characters");
  const row = await addMemory(
    { organizationId: c.get("orgId"), agentId: agent.id, userId: u.id },
    content,
  );
  return c.json({
    memory: { id: row!.id, content: row!.content, pinned: row!.pinned ?? false, createdAt: row!.created_at },
  });
});
app.patch("/api/agents/:id/memory/:memoryId", requireAuth, requireOrg, async (c) => {
  const u = c.get("user");
  const agent = await getOwnedAgent(u.id, c.get("orgId"), c.req.param("id")!);
  if (!agent) return c.json({ error: "Agent not found" }, 404);
  const b = parse(z.object({ pinned: z.boolean() }), await c.req.json().catch(() => null));
  if (!b) return bad(c);
  const ok = await setMemoryPinned(
    { organizationId: c.get("orgId"), agentId: agent.id, userId: u.id },
    c.req.param("memoryId")!,
    b.pinned,
  );
  if (!ok) return c.json({ error: "Memory not found" }, 404);
  return c.json({ ok: true });
});
app.delete("/api/agents/:id/memory/:memoryId", requireAuth, requireOrg, async (c) => {
  const u = c.get("user");
  const agent = await getOwnedAgent(u.id, c.get("orgId"), c.req.param("id")!);
  if (!agent) return c.json({ error: "Agent not found" }, 404);
  const ok = await deleteMemory(
    { organizationId: c.get("orgId"), agentId: agent.id, userId: u.id },
    c.req.param("memoryId")!,
  );
  if (!ok) return c.json({ error: "Memory not found" }, 404);
  return c.json({ ok: true });
});

// ---------- External memory API + API keys + MCP ----------

const UUID_RE_EXT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

app.get("/api/agents/:id/api-keys", requireAuth, requireOrg, async (c) => {
  const u = c.get("user");
  const agent = await getOwnedAgent(u.id, c.get("orgId"), c.req.param("id")!);
  if (!agent) return c.json({ error: "Agent not found" }, 404);
  const rows = await sql<
    any[]
  >`SELECT id, name, key_prefix, scopes, expires_at, revoked_at, last_used_at, created_at FROM api_keys
    WHERE agent_id=${agent.id} AND organization_id=${c.get("orgId")} AND user_id=${u.id}
    ORDER BY created_at DESC`;
  return c.json({
    apiKeys: rows.map((r) => ({
      id: r.id,
      name: r.name,
      keyPrefix: r.key_prefix,
      scopes: r.scopes,
      expiresAt: r.expires_at,
      revokedAt: r.revoked_at,
      lastUsedAt: r.last_used_at,
      createdAt: r.created_at,
    })),
  });
});

app.post("/api/agents/:id/api-keys", requireAuth, requireOrg, async (c) => {
  const u = c.get("user");
  const agent = await getOwnedAgent(u.id, c.get("orgId"), c.req.param("id")!);
  if (!agent) return c.json({ error: "Agent not found" }, 404);
  const raw: any = await c.req.json().catch(() => null);
  if (!raw || typeof raw.name !== "string" || raw.name.trim().length < 1) return bad(c);
  const scopes = parseApiKeyScopes(raw.scopes);
  if (!scopes) return bad(c, "Invalid scopes");
  const { token, prefix, hash } = generateApiKey();
  const rows = await sql<
    any[]
  >`INSERT INTO api_keys (organization_id, agent_id, user_id, name, key_prefix, key_hash, scopes) VALUES (${c.get("orgId")}, ${agent.id}, ${u.id}, ${raw.name.trim()}, ${prefix}, ${hash}, ${scopes}) RETURNING id, name, key_prefix, scopes, created_at`;
  const r = rows[0];
  return c.json(
    {
      apiKey: {
        id: r.id,
        name: r.name,
        keyPrefix: r.key_prefix,
        scopes: r.scopes,
        createdAt: r.created_at,
      },
      key: token,
    },
    201,
  );
});

app.delete("/api/agents/:id/api-keys/:keyId", requireAuth, requireOrg, async (c) => {
  const u = c.get("user");
  const agent = await getOwnedAgent(u.id, c.get("orgId"), c.req.param("id")!);
  if (!agent) return c.json({ error: "Agent not found" }, 404);
  const keyId = c.req.param("keyId")!;
  if (!UUID_RE_EXT.test(keyId)) return c.json({ error: "Invalid API key id" }, 400);
  const rows = await sql<
    any[]
  >`UPDATE api_keys SET revoked_at=now()
    WHERE id=${keyId} AND agent_id=${agent.id} AND organization_id=${c.get("orgId")}
      AND user_id=${u.id} AND revoked_at IS NULL RETURNING id`;
  if (!rows[0]) return c.json({ error: "API key not found" }, 404);
  return c.json({ ok: true });
});

app.get("/api/v1/memory", requireApiKey, requireScope("memory:read"), async (c) => {
  const k = c.get("apiKey");
  const scope = { organizationId: k.organizationId, agentId: k.agentId, userId: k.userId };
  const q = c.req.query("q") ?? c.req.query("query") ?? "";
  const limitRaw = Number(c.req.query("limit") ?? 50);
  const rows = q.trim()
    ? await searchMemory(scope, q, limitRaw)
    : await listMemory(scope, limitRaw);
  return c.json({ memory: rows.map(mapMemoryEntryExternal) });
});

app.get("/api/v1/memory/:id", requireApiKey, requireScope("memory:read"), async (c) => {
  const id = c.req.param("id")!;
  if (!UUID_RE_EXT.test(id)) return c.json({ error: "Invalid memory id" }, 400);
  const k = c.get("apiKey");
  const row = await getMemory(
    { organizationId: k.organizationId, agentId: k.agentId, userId: k.userId },
    id,
  );
  if (!row) return c.json({ error: "Memory not found" }, 404);
  return c.json({ memory: mapMemoryEntryExternal(row) });
});

app.post("/api/v1/memory", requireApiKey, requireScope("memory:write"), async (c) => {
  const b = parse(
    z.object({ content: z.string().min(1).max(10000) }),
    await c.req.json().catch(() => null),
  );
  if (!b) return bad(c);
  const content = validateMemoryContent(b.content);
  if (!content) return bad(c, "Content must be 1-10000 characters");
  const k = c.get("apiKey");
  const row = await addMemory(
    { organizationId: k.organizationId, agentId: k.agentId, userId: k.userId },
    content,
  );
  return c.json({ memory: mapMemoryEntryExternal(row!) }, 201);
});

app.delete("/api/v1/memory/:id", requireApiKey, requireScope("memory:delete"), async (c) => {
  const id = c.req.param("id")!;
  if (!UUID_RE_EXT.test(id)) return c.json({ error: "Invalid memory id" }, 400);
  const k = c.get("apiKey");
  const deleted = await deleteMemory(
    { organizationId: k.organizationId, agentId: k.agentId, userId: k.userId },
    id,
  );
  if (!deleted) return c.json({ error: "Memory not found" }, 404);
  return c.json({ ok: true, deleted: true, id });
});

app.post("/mcp", requireApiKey, async (c) => {
  const body = await c.req.json().catch(() => null);
  if (body === null) {
    return c.json(
      { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } },
      400,
    );
  }
  const k = c.get("apiKey");
  const payload = await handleMcpMessage(body, {
    organizationId: k.organizationId,
    agentId: k.agentId,
    userId: k.userId,
    scopes: k.scopes,
  });
  if (payload === null) return c.body(null, 202);
  if (body && typeof body === "object" && isNotification(body as any)) return c.body(null, 202);
  return c.json(payload);
});

app.get("/mcp", (c) =>
  c.json(
    { error: "Method Not Allowed. Use POST with an API key.", code: "method_not_allowed" },
    405,
  ),
);
app.get("/api/agents/:id/tasks", requireAuth, requireOrg, async (c) => {
  const u = c.get("user");
  const agent = await getOwnedAgent(u.id, c.get("orgId"), c.req.param("id")!);
  if (!agent) return c.json({ error: "Agent not found" }, 404);
  const rows = await sql<
    any[]
  >`SELECT * FROM scheduled_tasks WHERE agent_id=${agent.id}
    AND organization_id=${c.get("orgId")} AND user_id=${u.id} ORDER BY created_at DESC`;
  return c.json({ tasks: rows });
});
app.post("/api/agents/:id/tasks", requireAuth, requireOrg, async (c) => {
  const u = c.get("user");
  const agent = await getOwnedAgent(u.id, c.get("orgId"), c.req.param("id")!);
  if (!agent) return c.json({ error: "Agent not found" }, 404);
  const b = parse(
    z.object({ schedule: z.string(), prompt: z.string() }),
    await c.req.json().catch(() => null),
  );
  if (!b) return bad(c);
  const at = new Date(b.schedule);
  const r = await sql<
    any[]
  >`INSERT INTO scheduled_tasks (organization_id, agent_id, user_id, schedule, prompt, next_run_at) VALUES (${c.get("orgId")}, ${agent.id}, ${u.id}, ${b.schedule}, ${b.prompt}, ${Number.isNaN(at.getTime()) ? null : at.toISOString()}) RETURNING *`;
  return c.json({ task: r[0] });
});

// ---------- Chat / conversations ----------
app.route("/", projectRoutes);
app.route("/", artifactRoutes);
app.route("/", browserRoutes);
app.get("/api/agents/:id/conversations", requireAuth, requireOrg, async (c) => {
  const u = c.get("user");
  const agent = await getOwnedAgent(u.id, c.get("orgId"), c.req.param("id")!);
  if (!agent) return c.json({ error: "Agent not found" }, 404);
  const rows = await sql<
    any[]
  >`SELECT cv.*, p.mode AS project_mode FROM conversations cv
    LEFT JOIN coding_projects p ON p.conversation_id=cv.id
    WHERE cv.agent_id=${agent.id} AND cv.organization_id=${c.get("orgId")} AND cv.user_id=${u.id}
    ORDER BY cv.updated_at DESC LIMIT 50`;
  return c.json({
    conversations: rows.map((r) => ({
      id: r.id,
      organizationId: r.organization_id,
      agentId: r.agent_id,
      userId: r.user_id,
      title: r.title,
      status: r.status,
      projectMode: r.project_mode,
      mode: r.chat_mode ?? null,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    })),
  });
});
app.get("/api/conversations/:id/messages", requireAuth, requireOrg, async (c) => {
  const u = c.get("user");
  if (!z.uuid().safeParse(c.req.param("id")).success) return bad(c);
  const conv = await sql<
    any[]
  >`SELECT cv.* FROM conversations cv JOIN organization_members m ON m.organization_id=cv.organization_id
    AND m.user_id=cv.user_id WHERE cv.id=${c.req.param("id")!} AND cv.organization_id=${c.get("orgId")}
    AND cv.user_id=${u.id} LIMIT 1`;
  if (!conv[0]) return c.json({ error: "Conversation not found" }, 404);
  return c.json(await conversationView(conv[0], u.id));
});

/** The active version of a conversation, with the other versions of each message. */
async function conversationView(conversation: any, userId: string) {
  const rows = await activePath(conversation.id);
  const nodes = await treeNodes(conversation.id);
  const path = rows.map((row) => row.id as string);
  const versions = versionsFor(nodes, path);
  const links = await loadMessageArtifacts({ orgId: conversation.organization_id, userId }, path);
  const leaf = path.at(-1);
  // Messages below the leaf exist only after a checkpoint restore.
  const later = leaf ? nodes.filter((node) => node.parentId === leaf) : [];
  return {
    messages: rows.map((row) => ({
      ...mapMessage(row),
      ...links.get(row.id),
      ...(versions.has(row.id) ? { versions: versions.get(row.id) } : {}),
    })),
    continuation: later.length ? { count: later.length, messageId: later.at(-1)!.id } : null,
  };
}

async function ownedConversation(c: any) {
  const id = c.req.param("id");
  if (!z.uuid().safeParse(id).success) return undefined;
  const [conversation] = await sql<any[]>`
    SELECT * FROM conversations
    WHERE id=${id} AND user_id=${c.get("user").id} AND organization_id=${c.get("orgId")}`;
  return conversation;
}

const stopWaitMs = agentRuntimeConfig.heartbeatMs + 5_000;
const messageChoice = z.object({ messageId: z.uuid().transform((id) => id.toLowerCase()) });

app.post("/api/conversations/:id/branch", requireAuth, requireOrg, async (c) => {
  const b = parse(messageChoice, await c.req.json().catch(() => null));
  if (!b) return bad(c);
  const conversation = await ownedConversation(c);
  if (!conversation) return c.json({ error: "Percakapan tidak ditemukan." }, 404);
  const nodes = await treeNodes(conversation.id);
  if (!nodes.some((node) => node.id === b.messageId)) return c.json({ error: "Versi pesan tidak ditemukan." }, 404);
  await waitForStoppingRun(conversation.id, stopWaitMs);
  if (await conversationBusy(conversation.id, isRunning(conversation.agent_id, conversation.user_id))) {
    return c.json({ error: busyMessage }, 409);
  }
  await setActiveLeaf(conversation.id, latestLeaf(nodes, b.messageId));
  return c.json(await conversationView(conversation, conversation.user_id));
});

// Restoring a checkpoint only rewinds the conversation. Files and executed actions stay as they are.
app.post("/api/conversations/:id/restore", requireAuth, requireOrg, async (c) => {
  const b = parse(messageChoice, await c.req.json().catch(() => null));
  if (!b) return bad(c);
  const conversation = await ownedConversation(c);
  if (!conversation) return c.json({ error: "Percakapan tidak ditemukan." }, 404);
  const path = await activePath(conversation.id);
  const target = path.find((message) => message.id === b.messageId);
  if (!target || target.role !== "assistant") return c.json({ error: "Checkpoint tidak ditemukan." }, 404);
  await waitForStoppingRun(conversation.id, stopWaitMs);
  if (await conversationBusy(conversation.id, isRunning(conversation.agent_id, conversation.user_id))) {
    return c.json({ error: busyMessage }, 409);
  }
  await setActiveLeaf(conversation.id, target.id);
  return c.json(await conversationView(conversation, conversation.user_id));
});
app.patch("/api/conversations/:id", requireAuth, requireOrg, async (c) => {
  const b = parse(
    z.object({ title: z.string().trim().min(1).max(120) }),
    await c.req.json().catch(() => null),
  );
  if (!b) return bad(c, "Judul percakapan wajib diisi dan maksimal 120 karakter");
  const u = c.get("user");
  const rows = await sql<
    any[]
  >`UPDATE conversations SET title=${b.title}, updated_at=now()
    WHERE id=${c.req.param("id")!} AND organization_id=${c.get("orgId")} AND user_id=${u.id} RETURNING *`;
  if (!rows[0]) return c.json({ error: "Conversation not found" }, 404);
  return c.json({
    conversation: {
      id: rows[0].id,
      organizationId: rows[0].organization_id,
      agentId: rows[0].agent_id,
      userId: rows[0].user_id,
      title: rows[0].title,
      status: rows[0].status,
      createdAt: rows[0].created_at,
      updatedAt: rows[0].updated_at,
    },
  });
});
app.delete("/api/conversations/:id", requireAuth, requireOrg, async (c) => {
  const u = c.get("user");
  const rows = await sql<
    any[]
  >`DELETE FROM conversations WHERE id=${c.req.param("id")!}
    AND organization_id=${c.get("orgId")} AND user_id=${u.id} RETURNING id`;
  if (!rows[0]) return c.json({ error: "Conversation not found" }, 404);
  return c.json({ ok: true });
});
app.post("/api/agents/:id/chat-conversation",requireAuth,requireOrg,async c=>{
  const user=c.get("user").id,org=c.get("orgId");
  const agent=await getOwnedAgent(user,org,c.req.param("id")!);
  if(!agent)return c.json({error:"Agent tidak ditemukan."},404);
  const body=await c.req.json();
  const [row]=await sql`INSERT INTO conversations(organization_id,agent_id,user_id,title)
    VALUES(${org},${agent.id},${user},${String(body.content??"").slice(0,60)}) RETURNING id`;
  return c.json(row);
});
app.post("/api/chat", requireAuth, requireOrg, async (c) => {
  const b = parse(
    z.object({
      agentId: z.uuid(), content: z.string().min(1), retry: z.boolean().optional(),
      retryMessageId: z.uuid().transform((id) => id.toLowerCase()).optional(),
      editMessageId: z.uuid().transform((id) => id.toLowerCase()).optional(),
      conversationId: z.uuid().optional(),
      mode: z.enum(["plan", "agent"]).optional(),
      references: z.array(z.uuid().transform((id) => id.toLowerCase())).max(artifactReferenceLimit).optional(),
      reasoningEffort: z.enum(["auto", "none", "low", "medium", "high", "max"]).optional(),
    }),
    await c.req.json().catch(() => null),
  );
  if (!b) return bad(c);
  const u = c.get("user");
  const agent = await getOwnedAgent(u.id, c.get("orgId"), b.agentId);
  if (!agent) return c.json({ error: "Agent not found" }, 404);
  if (b.conversationId) {
    const [conversation] = await sql`
      SELECT id FROM conversations WHERE id=${b.conversationId} AND agent_id=${agent.id}
        AND organization_id=${c.get("orgId")} AND user_id=${u.id}`;
    if (!conversation) return c.json({ error: "Percakapan tidak ditemukan." }, 404);
  }
  let content = b.content;
  let mode = b.mode;
  let reasoningEffort: ReasoningEffort | undefined = b.reasoningEffort;
  let revisionIds = [...new Set<string>(b.references ?? [])];
  let conversationId = b.conversationId;
  // Retry and prompt edits create a new version next to the old one; nothing is overwritten.
  const retrying = Boolean(b.retry || b.retryMessageId || content.trim() === "/retry");
  let branchFrom: string | null | undefined;
  let replyTo: string | undefined;
  const scope = { orgId: c.get("orgId"), userId: u.id };
  const originalReferences = async (messageId: string) =>
    (await loadMessageArtifacts(scope, [messageId])).get(messageId)?.references.map((ref) => ref.revisionId) ?? [];
  if (retrying) {
    if (!conversationId) {
      const [latest] = await sql<any[]>`
        SELECT cv.id FROM conversations cv
        WHERE cv.agent_id=${agent.id} AND cv.user_id=${u.id} AND cv.organization_id=${c.get("orgId")}
          AND NOT EXISTS (SELECT 1 FROM coding_projects p WHERE p.conversation_id=cv.id)
        ORDER BY cv.updated_at DESC LIMIT 1`;
      conversationId = latest?.id;
    }
    const path = conversationId ? await activePath(conversationId) : [];
    const index = b.retryMessageId ? path.findIndex((message) => message.id === b.retryMessageId) : path.length - 1;
    const target = path.slice(0, index + 1).reverse().find((message) => message.role === "user");
    if (!target) return c.json({ error: "Tidak ada pesan yang bisa dicoba lagi." }, 400);
    content = target.content;
    mode = target.chat_mode ?? b.mode;
    reasoningEffort = target.reasoning_effort ?? undefined;
    const config = agent.model_config ?? {};
    if (reasoningEffort && !supportedReasoningEfforts(config.provider ?? "custom", config.model ?? "", config.baseUrl).includes(reasoningEffort)) {
      reasoningEffort = undefined;
    }
    revisionIds = await originalReferences(target.id);
    branchFrom = target.id;
    replyTo = target.id;
  } else if (b.editMessageId) {
    const path = conversationId ? await activePath(conversationId) : [];
    const target = path.find((message) => message.id === b.editMessageId && message.role === "user");
    if (!target) return c.json({ error: "Pesan yang diubah tidak ditemukan." }, 404);
    if (b.references === undefined) revisionIds = await originalReferences(target.id);
    branchFrom = target.parent_id ?? null;
  }
  if (conversationId) await waitForStoppingRun(conversationId, stopWaitMs);
  if (branchFrom !== undefined && conversationId &&
    await conversationBusy(conversationId, isRunning(agent.id, u.id))) {
    return c.json({ error: busyMessage }, 409);
  }
  const cfg = agent.model_config ?? {};
  if (reasoningEffort && !supportedReasoningEfforts(cfg.provider ?? "custom", cfg.model ?? "", cfg.baseUrl).includes(reasoningEffort)) {
    return c.json({ error: "Model aktif tidak mendukung pilihan reasoning tersebut." }, 400);
  }
  let references: Awaited<ReturnType<typeof loadArtifactReferences>>;
  try {
    references = await loadArtifactReferences(scope, revisionIds);
  } catch (error) {
    if (error instanceof ArtifactError) return c.json({ error: error.message }, error.status);
    throw error;
  }
  if (agentRuntimeConfig.enabled && (mode === "plan" || mode === "agent")) {
    if (!conversationId) {
      const conversations = await sql<any[]>`
        INSERT INTO conversations (organization_id, agent_id, user_id, title)
        VALUES (${c.get("orgId")}, ${agent.id}, ${u.id}, ${content.slice(0, 60)})
        RETURNING id`;
      conversationId = conversations[0].id;
    }
    const requestId = c.req.header("idempotency-key")?.trim().slice(0, 200) || randomUUID();
    let queued: Awaited<ReturnType<typeof enqueuePersistentRun>>;
    try {
      queued = await enqueuePersistentRun({
        organizationId: c.get("orgId"),
        userId: u.id,
        agentId: agent.id,
        conversationId,
        requestId,
        content,
        source: "dashboard",
        mode,
        reasoningEffort,
        branchFrom,
        replyTo,
        initialState: {
          objective: content,
          messages: [],
          model: {
            provider: cfg.provider ?? "custom",
            id: cfg.model ?? "",
            baseUrl: cfg.baseUrl,
          },
          mode,
          reasoningEffort,
          round: 0,
          referenceRevisionIds: revisionIds,
        },
      });
    } catch (error) {
      if (error instanceof ActiveRunConflictError) {
        return c.json({ error: error.message, runId: error.runId }, 409);
      }
      throw error;
    }
    return c.json(
      { conversationId, runId: queued.runId, status: "queued", duplicate: !queued.created },
      202,
    );
  }
  const previousLeaf = branchFrom !== undefined && conversationId ? await activeLeaf(conversationId) : null;
  if (branchFrom !== undefined && conversationId) await setActiveLeaf(conversationId, branchFrom);
  let result: Awaited<ReturnType<typeof chatWithAgent>>;
  try {
    result = await chatWithAgent({
      ...scope,
      agent,
      content,
      source: "dashboard",
      channelRole: "owner",
      conversationId,
      mode,
      references,
      reasoningEffort,
      replyTo,
    });
  } catch (error) {
    // Nothing was appended to the new branch, so put the previous version back on screen.
    if (error instanceof RunCancelledError) return c.json({
      conversationId:error.conversationId,runId:error.runId,status:"cancelled",
    });
    if (error instanceof RunRetryScheduledError) return c.json({
      conversationId:error.conversationId,runId:error.runId,status:"retrying",retryAt:error.retryAt.toISOString(),
    },202);
    if (branchFrom !== undefined && conversationId && await activeLeaf(conversationId) === branchFrom) {
      await setActiveLeaf(conversationId, previousLeaf);
    }
    throw error;
  }
  return c.json({
    conversation: result.conversation,
    message: result.message,
    toolEvents: result.toolEvents,
    codingRunId: result.codingRunId ?? null,
  });
});
app.get("/api/agents/:id/chat-options", requireAuth, requireOrg, async (c) => {
  if (!z.uuid().safeParse(c.req.param("id")).success) return bad(c);
  const agent = await getOwnedAgent(c.get("user").id, c.get("orgId"), c.req.param("id")!);
  if (!agent) return c.json({ error: "Agent not found" }, 404);
  const cfg = agent.model_config ?? {};
  return c.json({
    reasoningEfforts: supportedReasoningEfforts(cfg.provider ?? "custom", cfg.model ?? "", cfg.baseUrl),
    contextWindow: contextWindowFor(cfg.provider ?? "custom", cfg.model ?? "", cfg.baseUrl) ?? null,
  });
});
app.post("/api/chat/stop", requireAuth, requireOrg, async (c) => {
  const b: any = await c.req.json().catch(() => ({}));
  if (!z.uuid().safeParse(b.agentId).success) return bad(c);
  const userId = c.get("user").id;
  const orgId = c.get("orgId");
  if (!await getOwnedAgent(userId,orgId,b.agentId)) return c.json({ error:"Agent not found" },404);
  await requestAgentStop(orgId,userId,b.agentId);
  stopRun(b.agentId, c.get("user").id);
  return c.json({ ok: true });
});

app.get("/api/conversations/:id/coding-runs", requireAuth, requireOrg, async (c) => {
  const conv = await sql<
    any[]
  >`SELECT id FROM conversations WHERE id=${c.req.param("id")!}
    AND organization_id=${c.get("orgId")} AND user_id=${c.get("user").id} LIMIT 1`;
  if (!conv[0]) return c.json({ error: "Conversation not found" }, 404);
  const rows = await sql<any[]>`
    SELECT id, conversation_id, agent_id, status, rounds, workspace_id, events, error,
           created_at, updated_at, completed_at, assistant_message_id, retry_at,
           last_progress_at, completion_reason, failure_code, checkpoint_version,
           compaction_count, recovery_count, prompt_message_id, ${patchReviewRequired()} AS patch_review
    FROM coding_runs
    WHERE conversation_id=${c.req.param("id")!}
      AND organization_id=${c.get("orgId")}
      AND user_id=${c.get("user").id}
      AND NOT ${supersededFailure()}
    ORDER BY created_at`;
  const visible = await visibleRunRows(c.req.param("id")!, rows);
  return c.json({
    runs: visible.map((r) => ({
      id: r.id,
      conversationId: r.conversation_id,
      agentId: r.agent_id,
      status: r.status,
      rounds: r.rounds,
      workspaceId: r.workspace_id,
      events: r.events ?? [],
      error: r.error,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      completedAt: r.completed_at,
      assistantMessageId: r.assistant_message_id ?? null,
      promptMessageId: r.prompt_message_id ?? null,
      retryAt: r.retry_at,
      lastProgressAt: r.last_progress_at,
      completionReason: r.completion_reason,
      failureCode: r.failure_code,
      checkpointVersion: Number(r.checkpoint_version ?? 0),
      compactionCount: r.compaction_count,
      recoveryCount: r.recovery_count,
      patchReviewRequired: r.patch_review,
      canResume: !r.patch_review && Number(r.checkpoint_version ?? 0) > 0 && ["failed", "paused", "waiting_input"].includes(r.status),
    })),
  });
});

/** Runs of the active version only; runs of other versions stay stored. */
async function visibleRunRows(conversationId: string, rows: any[]) {
  const path = new Set<string>((await activePath(conversationId)).map((message) => message.id));
  const ids = new Set(visibleRuns(rows.map((row) => ({
    id: row.id as string,
    assistantMessageId: row.assistant_message_id as string | null,
    promptMessageId: row.prompt_message_id as string | null,
  })), path).map((run) => run.id));
  return rows.filter((row) => ids.has(row.id));
}

app.get("/api/coding-runs/:id/events", requireAuth, requireOrg, async (c) => {
  const rows = await sql<any[]>`
    SELECT id, status, rounds, workspace_id, events, error, created_at, updated_at, completed_at
    FROM coding_runs
    WHERE id=${c.req.param("id")!}
      AND organization_id=${c.get("orgId")}
      AND user_id=${c.get("user").id}
    LIMIT 1`;
  if (!rows[0]) return c.json({ error: "Coding run not found" }, 404);
  if (!c.req.header("accept")?.includes("text/event-stream")) return c.json(rows[0]);
  const parsedAfter = Number(c.req.query("after") ?? "0");
  let cursor = Number.isSafeInteger(parsedAfter) && parsedAfter >= 0 ? parsedAfter : 0;
  return streamSSE(c, async (stream) => {
    while (!stream.closed) {
      const events = await sql<any[]>`
        SELECT seq, kind, payload, created_at
        FROM coding_run_events
        WHERE run_id=${c.req.param("id")!}
          AND organization_id=${c.get("orgId")}
          AND user_id=${c.get("user").id}
          AND seq > ${cursor}
        ORDER BY seq
        LIMIT 200`;
      for (const event of events) {
        cursor = Number(event.seq);
        await stream.writeSSE({
          id: String(event.seq),
          event: event.kind,
          data: JSON.stringify({ ...event.payload, createdAt: event.created_at }),
        });
      }
      if (events.length === 200) continue;
      const statuses = await sql<any[]>`
        SELECT status FROM coding_runs
        WHERE id=${c.req.param("id")!}
          AND organization_id=${c.get("orgId")}
          AND user_id=${c.get("user").id}`;
      if (!statuses[0] || ["completed", "failed", "cancelled"].includes(statuses[0].status)) break;
      await stream.sleep(1_000);
    }
  });
});

app.post("/api/coding-runs/:id/stop", requireAuth, requireOrg, async (c) => {
  const rows = await sql<any[]>`
    SELECT agent_id, user_id
    FROM coding_runs
    WHERE id=${c.req.param("id")!}
      AND organization_id=${c.get("orgId")}
      AND user_id=${c.get("user").id}
    LIMIT 1`;
  if (!rows[0]) return c.json({ error: "Coding run not found" }, 404);
  const stopped = await requestStop(c.get("orgId"), c.get("user").id, c.req.param("id")!);
  if (stopped) stopRun(rows[0].agent_id, rows[0].user_id);
  return c.json({ ok: stopped });
});

app.get("/api/coding-runs/:id", requireAuth, requireOrg, async (c) => {
  const rows = await sql<any[]>`
    SELECT id, conversation_id, agent_id, status, rounds, workspace_id,
           checkpoint_version, last_progress_at, completion_reason, failure_code,
           input_tokens, output_tokens, total_tokens, usage_estimated,
           compaction_count, recovery_count, retry_at, stop_requested_at,
           created_at, updated_at, completed_at,
           ${patchReviewRequired()} AS patch_review,
           NOT ${supersededFailure()} AND NOT EXISTS(SELECT 1 FROM shell_approvals a
             LEFT JOIN coding_approval_results proof
               ON proof.approval_id=a.id AND proof.organization_id=coding_runs.organization_id AND proof.user_id=coding_runs.user_id
             WHERE a.run_id=coding_runs.id AND a.organization_id=coding_runs.organization_id AND a.user_id=coding_runs.user_id
               AND (a.status='approved' OR a.execution_uncertain OR (proof.approval_id IS NOT NULL AND proof.finalized_at IS NULL))) AS approval_resume_safe
    FROM coding_runs
    WHERE id=${c.req.param("id")!}
      AND organization_id=${c.get("orgId")}
      AND user_id=${c.get("user").id}
    LIMIT 1`;
  if (!rows[0]) return c.json({ error: "Coding run not found" }, 404);
  const { approval_resume_safe, patch_review, ...row } = rows[0];
  return c.json({
    ...row,
    patchReviewRequired: patch_review,
    canResume: !patch_review && approval_resume_safe && row.checkpoint_version > 0 && ["failed", "paused", "waiting_input"].includes(row.status),
  });
});

app.post("/api/coding-runs/:id/skip-clarification", requireAuth, requireOrg, async (c) => {
  const skipped = await skipClarification({
    organizationId: c.get("orgId"),
    userId: c.get("user").id,
    runId: c.req.param("id")!,
  });
  if (!skipped) return c.json({ error: "Pertanyaan ini sudah tidak menunggu jawaban." }, 409);
  return c.json({ ok: true, status: "cancelled" });
});

app.post("/api/coding-runs/:id/resume", requireAuth, requireOrg, async (c) => {
  const body = parse(
    z.object({ instruction: z.string().max(4_000).optional() }),
    await c.req.json().catch(() => ({})),
  );
  if (!body) return bad(c);
  const resumed = await resumeRun({
    organizationId: c.get("orgId"),
    userId: c.get("user").id,
    runId: c.req.param("id")!,
    instruction: body.instruction,
  });
  if (!resumed) return c.json({ error: "Run tidak dapat dilanjutkan dari checkpoint." }, 409);
  if (resumed.status === "running") {
    void inlineAgentWorker.runClaimed(resumed.lease).catch(() =>
      console.warn("Inline resume could not start; its lease remains recoverable."));
  }
  return c.json({ ok: true, status: resumed.status, message: resumed.message && mapMessage(resumed.message) }, 202);
});

app.get("/api/agent-runs/active", requireAuth, requireOrg, async (c) => {
  const rows = await sql<any[]>`
    SELECT id, conversation_id, agent_id, status, rounds, last_progress_at,
           retry_at, created_at, updated_at
    FROM coding_runs
    WHERE organization_id=${c.get("orgId")}
      AND user_id=${c.get("user").id}
      AND status IN ('queued', 'running', 'retrying', 'waiting', 'waiting_input')
    ORDER BY created_at DESC`;
  return c.json({
    runs: rows.map((row) => ({
      id: row.id,
      conversationId: row.conversation_id,
      agentId: row.agent_id,
      status: row.status,
      rounds: row.rounds,
      lastProgressAt: row.last_progress_at,
      retryAt: row.retry_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    })),
  });
});

// ---------- GitHub (GitHub App, user authorization) ----------
const htmlEscape = (s: string) =>
  s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

function githubPopupResult(ok: boolean, message: string) {
  const payload = JSON.stringify({ type: "kataku-github", ok, message }).replace(/</g, "\\u003c");
  const target = JSON.stringify(config.appUrl).replace(/</g, "\\u003c");
  return `<!doctype html><html lang="id"><meta charset="utf-8"><title>GitHub</title>
<body style="font:16px system-ui;margin:48px auto;max-width:420px;padding:0 16px">
<p>${htmlEscape(message)}</p><p>Jendela ini bisa ditutup.</p>
<script>try{window.opener&&window.opener.postMessage(${payload},${target})}catch(e){}${ok ? "window.close();" : ""}</script>
</body></html>`;
}

app.get("/api/github/status", requireAuth, async (c) => {
  if (!githubEnabled()) return c.json({ enabled: false, connected: false });
  const conn = await getConnection(c.get("user").id);
  return c.json({
    enabled: true,
    connected: Boolean(conn),
    login: conn?.login ?? null,
    installUrl: installUrl(),
  });
});

app.post("/api/github/connect", requireAuth, (c) => {
  if (!githubEnabled()) return c.json({ error: "Integrasi GitHub belum dikonfigurasi di server." }, 503);
  return c.json({ url: authorizeUrl(createState(c.get("user").id)) });
});

app.get("/api/github/callback", requireAuth, async (c) => {
  if (!githubEnabled()) return c.html(githubPopupResult(false, "Integrasi GitHub belum dikonfigurasi."), 503);
  const userId = c.get("user").id;
  const code = c.req.query("code");
  const state = c.req.query("state");
  if (c.req.query("error")) return c.html(githubPopupResult(false, "Otorisasi GitHub dibatalkan."), 400);
  // GitHub calls back without `state` after an app installation. That code is not bound to this
  // browser session, so it is never exchanged; restart the flow with a fresh state instead.
  if (!state) return c.redirect(authorizeUrl(createState(userId)));
  if (!code) return c.html(githubPopupResult(false, "Otorisasi GitHub dibatalkan."), 400);
  if (!verifyState(state, userId))
    return c.html(githubPopupResult(false, "Sesi otorisasi tidak valid atau kedaluwarsa. Coba lagi."), 400);
  try {
    const tokens = await exchangeCode(code);
    const viewer = await fetchViewer(tokens.accessToken);
    await saveConnection(userId, viewer, tokens);
    return c.html(githubPopupResult(true, `GitHub terhubung sebagai ${viewer.login}.`));
  } catch {
    return c.html(githubPopupResult(false, "Gagal menghubungkan GitHub. Coba lagi."), 502);
  }
});

async function withGithub<T>(c: any, fn: (token: string) => Promise<T>) {
  if (!githubEnabled()) return c.json({ error: "Integrasi GitHub belum dikonfigurasi di server." }, 503);
  const conn = await getConnection(c.get("user").id);
  if (!conn) return c.json({ error: "GitHub belum terhubung.", code: "not_connected" }, 401);
  try {
    return c.json(await fn(conn.token));
  } catch (err) {
    if (err instanceof GithubError && err.status === 401) {
      await deleteConnection(c.get("user").id);
      return c.json({ error: "Akses GitHub berakhir. Hubungkan ulang.", code: "not_connected" }, 401);
    }
    if (err instanceof GithubError && (err.status === 403 || err.status === 429))
      return c.json({ error: "Batas permintaan GitHub tercapai. Coba lagi sebentar lagi." }, 429);
    if (err instanceof GithubError && err.status === 404)
      return c.json({ error: "Repositori tidak ditemukan atau tidak bisa diakses." }, 404);
    return c.json({ error: "GitHub sedang tidak bisa dihubungi." }, 502);
  }
}

app.get("/api/github/repos", requireAuth, (c) => withGithub(c, (token) => listRepos(token)));

app.get("/api/github/repos/:owner/:repo/branches", requireAuth, (c) => {
  const owner = c.req.param("owner")!;
  const repo = c.req.param("repo")!;
  if (!isRepoName(owner) || !isRepoName(repo)) return bad(c, "Nama repositori tidak valid");
  return withGithub(c, async (token) => ({ branches: await listBranches(token, owner, repo) }));
});

app.delete("/api/github/connection", requireAuth, async (c) => {
  const userId = c.get("user").id;
  if (githubEnabled()) {
    const conn = await getConnection(userId);
    if (conn) await revokeGrant(conn.token);
  }
  await deleteConnection(userId);
  return c.json({ ok: true });
});

// ---------- Shell approvals (human-in-the-loop) ----------
const mapShellApproval = (r: any) => ({
  id: r.id,
  conversationId: r.conversation_id,
  agentId: r.agent_id,
  command: r.command,
  cwd: r.cwd,
  status: r.status,
  result: r.result ?? null,
  error: r.error ?? null,
  expiresAt: r.expires_at,
  decidedAt: r.decided_at ?? null,
  executedAt: r.executed_at ?? null,
  createdAt: r.created_at,
  kind: r.kind ?? "shell",
  toolName: r.tool_name ?? null,
  workspaceId: r.workspace_id ?? null,
  runId:r.run_id,toolCallId:r.tool_call_id,baseVersion:r.base_version,
});

app.get("/api/conversations/:id/shell-approvals", requireAuth, requireOrg, async (c) => {
  const u = c.get("user");
  const conv = await sql<
    any[]
  >`SELECT * FROM conversations WHERE id=${c.req.param("id")!} AND user_id=${u.id} AND organization_id=${c.get("orgId")} LIMIT 1`;
  if (!conv[0]) return c.json({ error: "Conversation not found" }, 404);
  await expireApprovalReviews({ orgId:c.get("orgId"),userId:u.id,conversationId:conv[0].id });
  await recoverConversationApprovals({ orgId:c.get("orgId"),userId:u.id,conversationId:conv[0].id });
  const rows = await sql<
    any[]
  >`SELECT * FROM shell_approvals
    WHERE conversation_id=${conv[0].id} AND organization_id=${c.get("orgId")} AND user_id=${u.id}
    ORDER BY created_at DESC`;
  const path = new Set<string>((await activePath(conv[0].id)).map((message) => message.id));
  const runs = await sql<any[]>`SELECT id, assistant_message_id, prompt_message_id FROM coding_runs
    WHERE conversation_id=${conv[0].id} AND organization_id=${c.get("orgId")} AND user_id=${u.id}
      AND NOT ${supersededFailure()}
    ORDER BY created_at`;
  const visible = new Set((await visibleRunRows(conv[0].id, runs)).map((run) => run.id));
  return c.json({
    approvals: rows
      .filter((row) => row.run_id
        ? visible.has(row.run_id)
        : !row.prompt_message_id || path.has(row.prompt_message_id))
      .map(mapShellApproval),
  });
});

app.post("/api/shell-approvals/:id/stop",requireAuth,requireOrg,async c=>{
  const stopped = await stopApproval(c.req.param("id")!,{orgId:c.get("orgId"),userId:c.get("user").id});
  if(!stopped)return c.json({error:"Operasi tidak aktif."},404);
  return c.json({ok:true});
});
app.post("/api/shell-approvals/:id/decide", requireAuth, requireOrg, async (c) => {
  const b = parse(
    z.object({ decision: z.enum(["approved", "rejected"]),baseVersion:z.string().nullish() }),
    await c.req.json().catch(() => null),
  );
  if (!b) return bad(c);
  const u = c.get("user");
  const orgId = c.get("orgId");
  const rows = await sql<
    any[]
  >`SELECT *,expires_at<=clock_timestamp() AS review_expired FROM shell_approvals WHERE id=${c.req.param("id")!} AND organization_id=${orgId} AND user_id=${u.id} LIMIT 1`;
  const approval = rows[0];
  if (!approval) return c.json({ error: "Approval not found" }, 404);
  if (approval.status !== "pending")
    return c.json({ error: "Persetujuan ini sudah diputuskan." }, 409);
  if (approval.review_expired) {
    await expireApprovalReviews({ orgId,userId:u.id,conversationId:approval.conversation_id });
    return c.json({ error: "Persetujuan ini sudah kedaluwarsa." }, 409);
  }
  if(isManagedApproval(approval)){
    if(b.decision==="approved"&&approval.base_version&&b.baseVersion!==approval.base_version)
      return c.json({error:"Diff berubah. Periksa perubahan terbaru."},409);
    const error=await decideCoding(approval,b.decision==="approved");
    if(error)return c.json({error},409);
    const [latest]=await sql`SELECT * FROM shell_approvals
      WHERE id=${approval.id} AND organization_id=${orgId} AND user_id=${u.id}`;
    return c.json({approval:mapShellApproval(latest)});
  }
  if (b.decision === "rejected") {
    await sql`UPDATE shell_approvals SET status='rejected', decided_at=now()
      WHERE id=${approval.id} AND organization_id=${orgId} AND user_id=${u.id}`;
    await sql`INSERT INTO messages (conversation_id, role, content, source) VALUES (${approval.conversation_id}, 'assistant', ${normalizeMarkdownAnswer(`Perintah ditolak dan tidak dijalankan: \`${approval.command}\``)}, 'dashboard')`;
    const after = await sql<any[]>`SELECT * FROM shell_approvals
      WHERE id=${approval.id} AND organization_id=${orgId} AND user_id=${u.id}`;
    return c.json({ approval: mapShellApproval(after[0]) });
  }
  await sql`UPDATE shell_approvals SET status='approved', decided_at=now()
    WHERE id=${approval.id} AND organization_id=${orgId} AND user_id=${u.id}`;
  const output = await runShellCommand(approval.command);
  const failed = output.startsWith("Perintah gagal dijalankan:");
  await sql`UPDATE shell_approvals SET status=${failed ? "failed" : "executed"}, result=${output}, error=${failed ? output : null}, executed_at=now()
    WHERE id=${approval.id} AND organization_id=${orgId} AND user_id=${u.id}`;
  await sql`INSERT INTO messages (conversation_id, role, content, source) VALUES (${approval.conversation_id}, 'assistant', ${normalizeMarkdownAnswer(`Hasil perintah \`${approval.command}\`:\n\n${output}`)}, 'dashboard')`;
  await sql`UPDATE conversations SET updated_at=now()
    WHERE id=${approval.conversation_id} AND organization_id=${orgId} AND user_id=${u.id}`;
  const after = await sql<any[]>`SELECT * FROM shell_approvals
    WHERE id=${approval.id} AND organization_id=${orgId} AND user_id=${u.id}`;
  return c.json({ approval: mapShellApproval(after[0]) });
});

// ---------- Channels: Telegram (1 bot per agent) ----------
app.get("/api/agents/:id/channels", requireAuth, requireOrg, async (c) => {
  const u = c.get("user");
  const agent = await getOwnedAgent(u.id, c.get("orgId"), c.req.param("id")!);
  if (!agent) return c.json({ error: "Agent not found" }, 404);
  const rows = await sql<
    any[]
  >`SELECT id, organization_id, agent_id, type, is_home, created_at, config FROM channels WHERE agent_id=${agent.id}`;
  return c.json({
    channels: rows.map((r) => ({
      id: r.id,
      organizationId: r.organization_id,
      agentId: r.agent_id,
      type: r.type,
      isHome: r.is_home,
      status: r.config?.status ?? "connected",
      botUsername: r.config?.botUsername ?? null,
      error: r.config?.error ?? null,
      createdAt: r.created_at,
    })),
  });
});
app.post("/api/agents/:id/channels/telegram", requireAuth, requireOrg, async (c) => {
  const u = c.get("user");
  const agent = await getOwnedAgent(u.id, c.get("orgId"), c.req.param("id")!);
  if (!agent) return c.json({ error: "Agent not found" }, 404);
  const b = parse(z.object({ botToken: z.string().min(10) }), await c.req.json().catch(() => null));
  if (!b) return bad(c);
  const me = await telegramApi(b.botToken, "getMe", {});
  const hash = botTokenHash(b.botToken);
  const dup = await sql`SELECT id FROM channels WHERE bot_token_hash=${hash} AND agent_id <> ${agent.id}`;
  if (dup.length)
    return c.json({ error: "Bot token already used by another channel (1 bot per agent)" }, 409);
  const webhookUrl = `${config.publicUrl}/webhooks/telegram`;
  if (!config.publicUrl.startsWith("https://"))
    return c.json({ error: "PUBLIC_URL harus menggunakan HTTPS agar webhook Telegram dapat bekerja" }, 400);
  const webhookSecret = randomToken(32);
  const ch = await sql<
    any[]
  >`INSERT INTO channels (organization_id, agent_id, type, credentials_encrypted, bot_token_hash, config) VALUES (${c.get("orgId")}, ${agent.id}, 'telegram', ${encryptSecret(b.botToken)}, ${hash}, ${sql.json({ botUsername: me.username, webhookUrl, status: "connecting", error: null, webhookSecret })}) ON CONFLICT (agent_id, type) DO UPDATE SET credentials_encrypted=EXCLUDED.credentials_encrypted, bot_token_hash=EXCLUDED.bot_token_hash, config=EXCLUDED.config RETURNING *`;
  try {
    await telegramApi(b.botToken, "setWebhook", {
      url: `${webhookUrl}/${ch[0].id}`,
      secret_token: webhookSecret,
      allowed_updates: ["message", "edited_message"],
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : "Telegram webhook gagal dibuat";
    await sql`UPDATE channels SET config=${sql.json({ botUsername: me.username, webhookUrl, status: "error", error: message, webhookSecret })} WHERE id=${ch[0].id}`;
    return c.json({ error: message, code: "telegram_webhook_failed" }, 502);
  }
  await sql`UPDATE channels SET config=${sql.json({ botUsername: me.username, webhookUrl, status: "connected", error: null, webhookSecret })} WHERE id=${ch[0].id}`;
  return c.json({
    channel: {
      id: ch[0].id,
      type: "telegram",
      botUsername: me.username,
      isHome: ch[0].is_home,
      status: "connected",
    },
  });
});
app.delete("/api/channels/:id", requireAuth, async (c) => {
  const rows = await sql<
    any[]
  >`SELECT ch.* FROM channels ch JOIN agents a ON a.id=ch.agent_id WHERE ch.id=${c.req.param("id")!} AND a.owner_user_id=${c.get("user").id} LIMIT 1`;
  const channel = rows[0];
  if (!channel) return c.json({ error: "Channel not found" }, 404);
  if (channel.credentials_encrypted) {
    const token = decryptSecret(channel.credentials_encrypted);
    try {
      await telegramApi(token, "deleteWebhook", { drop_pending_updates: false });
    } catch (e) {
      const message = e instanceof Error ? e.message : "Telegram webhook gagal dihapus";
      return c.json({ error: message, code: "telegram_webhook_delete_failed" }, 502);
    }
  }
  await sql`DELETE FROM channels WHERE id=${channel.id}`;
  return c.json({ ok: true });
});
app.get("/api/channels/:id/users", requireAuth, async (c) => {
  const ch = await sql<
    any[]
  >`SELECT ch.* FROM channels ch JOIN agents a ON a.id=ch.agent_id WHERE ch.id=${c.req.param("id")!} AND a.owner_user_id=${c.get("user").id} LIMIT 1`;
  if (!ch[0]) return c.json({ error: "Channel not found" }, 404);
  const rows = await sql<
    any[]
  >`SELECT cu.*, u.email FROM channel_users cu JOIN users u ON u.id=cu.user_id WHERE cu.channel_id=${ch[0].id}`;
  return c.json({
    channelUsers: rows.map((r) => ({
      id: r.id,
      channelId: r.channel_id,
      userId: r.user_id,
      email: r.email,
      externalUserId: r.external_user_id,
      role: r.role,
      status: r.status,
      method: r.method,
    })),
  });
});
// Link own Telegram ID to account, then owner approves (creates pending pairing for owner to approve)
app.post("/api/channels/:id/link", requireAuth, async (c) => {
  const b = parse(
    z.object({ externalUserId: z.string().regex(/^\d{1,20}$/, "Telegram ID harus berupa angka") }),
    await c.req.json().catch(() => null),
  );
  if (!b) return bad(c);
  const ch = await sql<any[]>`SELECT * FROM channels WHERE id=${c.req.param("id")!} LIMIT 1`;
  if (!ch[0]) return c.json({ error: "Channel not found" }, 404);
  const u = c.get("user");
  const isOwnerAgent =
    (await sql`SELECT 1 FROM agents WHERE id=${ch[0].agent_id} AND owner_user_id=${u.id}`).length >
    0;
  const role = isOwnerAgent ? "owner" : "member";
  const status = isOwnerAgent ? "allowed" : "pending";
  const expiresAt = isOwnerAgent ? null : new Date(Date.now() + 24 * 60 * 60 * 1000);
  const externalOwner = await sql<any[]>`
    SELECT user_id FROM channel_users
    WHERE channel_id=${ch[0].id} AND external_user_id=${b.externalUserId} AND user_id<>${u.id}
    LIMIT 1`;
  if (externalOwner[0])
    return c.json({ error: "Telegram ID tersebut sudah ditautkan ke akun lain" }, 409);
  const r = await sql<
    any[]
  >`INSERT INTO channel_users (channel_id, user_id, external_user_id, role, status, method, expires_at)
    VALUES (${ch[0].id}, ${u.id}, ${b.externalUserId}, ${role}, ${status}, 'pairing', ${expiresAt})
    ON CONFLICT (channel_id, user_id) DO UPDATE
      SET external_user_id=EXCLUDED.external_user_id,
          role=EXCLUDED.role,
          status=EXCLUDED.status,
          method=EXCLUDED.method,
          expires_at=EXCLUDED.expires_at
    RETURNING *`;
  return c.json({ channelUser: r[0], needsApproval: !isOwnerAgent });
});
app.post("/api/channels/:id/users/:cuId/approve", requireAuth, async (c) => {
  const ch = await sql<
    any[]
  >`SELECT ch.* FROM channels ch JOIN agents a ON a.id=ch.agent_id WHERE ch.id=${c.req.param("id")!} AND a.owner_user_id=${c.get("user").id} LIMIT 1`;
  if (!ch[0]) return c.json({ error: "Channel not found" }, 404);
  await sql`UPDATE channel_users SET status='allowed', expires_at=NULL WHERE id=${c.req.param("cuId")!} AND channel_id=${ch[0].id} AND status='pending' AND (expires_at IS NULL OR expires_at>now())`;
  return c.json({ ok: true });
});
app.post("/api/channels/:id/users/:cuId/revoke", requireAuth, async (c) => {
  const ch = await sql<
    any[]
  >`SELECT ch.* FROM channels ch JOIN agents a ON a.id=ch.agent_id WHERE ch.id=${c.req.param("id")!} AND a.owner_user_id=${c.get("user").id} LIMIT 1`;
  if (!ch[0]) return c.json({ error: "Channel not found" }, 404);
  await sql`UPDATE channel_users SET status='revoked' WHERE id=${c.req.param("cuId")!} AND channel_id=${ch[0].id}`;
  return c.json({ ok: true });
});
app.post("/api/channels/:id/home", requireAuth, async (c) => {
  const ch = await sql<
    any[]
  >`SELECT ch.* FROM channels ch JOIN agents a ON a.id=ch.agent_id WHERE ch.id=${c.req.param("id")!} AND a.owner_user_id=${c.get("user").id} LIMIT 1`;
  if (!ch[0]) return c.json({ error: "Channel not found" }, 404);
  await sql`UPDATE channels SET is_home=false WHERE agent_id=${ch[0].agent_id}`;
  await sql`UPDATE channels SET is_home=true WHERE id=${ch[0].id}`;
  return c.json({ ok: true });
});

app.post("/webhooks/telegram/:channelId", async (c) => {
  const ch = await sql<any[]>`SELECT * FROM channels WHERE id=${c.req.param("channelId")!} LIMIT 1`;
  if (!ch[0]) return c.json({ ok: true });
  const expectedSecret = ch[0].config?.webhookSecret;
  const receivedSecret = c.req.header("X-Telegram-Bot-Api-Secret-Token") ?? "";
  if (!verifyTelegramWebhookSecret(expectedSecret, receivedSecret))
    return c.json({ error: "Invalid Telegram webhook secret" }, 401);
  const update = await c.req.json().catch(() => null);
  if (update)
    handleTelegramUpdate(ch[0], update).catch((e) => console.error("telegram update failed", e));
  return c.json({ ok: true });
});

app.post("/webhooks/github", async (c) => {
  if (!config.github.webhookSecret) return c.json({ error: "GitHub webhook is not configured" }, 503);
  const signature = c.req.header("X-Hub-Signature-256") ?? "";
  const body = await c.req.text();
  const expected = `sha256=${createHmac("sha256", config.github.webhookSecret).update(body).digest("hex")}`;
  const valid =
    signature.length === expected.length &&
    timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
  if (!valid) return c.json({ error: "Invalid webhook signature" }, 401);
  const event = c.req.header("X-GitHub-Event") ?? "unknown";
  const delivery = c.req.header("X-GitHub-Delivery") ?? "unknown";
  console.log(`GitHub webhook received: ${event} (${delivery})`);
  return c.json({ ok: true });
});

startScheduler();
if (import.meta.main) inlineAgentWorker.start();
if (import.meta.main) startLiveEvaluation();
if (import.meta.main) for(const signal of ["SIGTERM","SIGINT"] as const) {
  process.on(signal,async()=>{stopQuality();await inlineAgentWorker.stop();process.exit(0);});
}
export default {
  port: config.port,
  fetch(request: Request, server?: Bun.Server<undefined>) {
    if(qualityControl.draining)return new Response("Server draining",{status:503});
    if (request.method === "POST" && /^\/api\/(?:chat|agents\/[^/]+\/projects|shell-approvals\/[^/]+\/decide|conversations\/[^/]+\/(?:preview|branch|restore))$/.test(new URL(request.url).pathname)) {
      server?.timeout(request, 255);
    }
    return app.fetch(request);
  },
};
console.log(
  `kataku server listening on :${config.port} (SMTP ${smtpEnabled() ? "on" : "off — verification disabled"})`,
);
