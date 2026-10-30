import type { Context, Next } from "hono";
import { getCookie } from "hono/cookie";
import { sha256 } from "./crypto";
import { sql } from "./db";

export type AuthUser = { id: string; email: string; name: string | null };
declare module "hono" {
  interface ContextVariableMap {
    user: AuthUser;
    orgId: string;
    apiKey: import("./api-key").ApiKeyContext;
  }
}

export async function requireAuth(c: Context, next: Next) {
  const token =
    getCookie(c, "kataku_session") ?? c.req.header("Authorization")?.replace("Bearer ", "");
  if (!token) return c.json({ error: "Unauthorized" }, 401);
  const rows = await sql<{ id: string; email: string; name: string | null }[]>`
    SELECT u.id, u.email, u.name FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ${sha256(token)} AND s.expires_at > now() LIMIT 1`;
  if (!rows[0]) return c.json({ error: "Unauthorized" }, 401);
  c.set("user", rows[0]);
  await next();
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function requireOrg(c: Context, next: Next) {
  const user = c.get("user");
  const orgId = c.req.header("X-Organization-Id") ?? c.req.query("organizationId") ?? "";
  if (!UUID_RE.test(orgId)) return c.json({ error: "Organization access denied" }, 403);
  const rows = await sql<{ organization_id: string }[]>`
    SELECT organization_id FROM organization_members WHERE user_id = ${user.id} AND organization_id = ${orgId} LIMIT 1`;
  if (!rows[0]) return c.json({ error: "Organization access denied" }, 403);
  c.set("orgId", orgId);
  await next();
}

export async function isOrgOwner(userId: string, orgId: string) {
  const r =
    await sql`SELECT 1 FROM organization_members WHERE user_id=${userId} AND organization_id=${orgId} AND role='owner' LIMIT 1`;
  return r.length > 0;
}
export async function getOwnedAgent(userId: string, orgId: string, agentId: string) {
  const r = await sql<
    any[]
  >`SELECT * FROM agents WHERE id=${agentId} AND organization_id=${orgId} AND owner_user_id=${userId} LIMIT 1`;
  return r[0] as any | undefined;
}
