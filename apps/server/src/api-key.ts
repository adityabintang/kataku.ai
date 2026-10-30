import type { Context, Next } from "hono";
import { randomToken, sha256 } from "./crypto";
import { sql } from "./db";

export type ApiKeyScope = "memory:read" | "memory:write" | "memory:delete";
export type ApiKeyContext = {
  id: string;
  organizationId: string;
  agentId: string;
  userId: string;
  scopes: ApiKeyScope[];
};

export const API_KEY_PREFIX = "kat_";
export const DEFAULT_API_KEY_SCOPES: ApiKeyScope[] = [
  "memory:read",
  "memory:write",
  "memory:delete",
];

declare module "hono" {
  interface ContextVariableMap {
    apiKey: ApiKeyContext;
  }
}

export function generateApiKey(): { token: string; prefix: string; hash: string } {
  const token = `${API_KEY_PREFIX}${randomToken(32)}`;
  return { token, prefix: token.slice(0, 12), hash: sha256(token) };
}

export function parseApiKeyScopes(value: unknown): ApiKeyScope[] | null {
  if (value === undefined) return [...DEFAULT_API_KEY_SCOPES];
  if (!Array.isArray(value) || value.length === 0) return null;
  const allowed = new Set<string>(DEFAULT_API_KEY_SCOPES);
  if (!value.every((s) => typeof s === "string" && allowed.has(s))) return null;
  return [...new Set(value as ApiKeyScope[])];
}

export function hasScope(apiKey: { scopes: string[] }, scope: ApiKeyScope): boolean {
  return apiKey.scopes.includes(scope);
}

function readBearer(c: Context): string | null {
  const header = c.req.header("Authorization") ?? "";
  if (header.startsWith("Bearer ")) return header.slice("Bearer ".length);
  const apiKeyHeader = c.req.header("X-Api-Key");
  if (apiKeyHeader) return apiKeyHeader;
  return null;
}

export async function requireApiKey(c: Context, next: Next) {
  const token = readBearer(c);
  if (!token || !token.startsWith(API_KEY_PREFIX)) {
    return c.json({ error: "Invalid API key", code: "invalid_api_key" }, 401);
  }
  const rows = await sql<
    {
      id: string;
      organization_id: string;
      agent_id: string;
      user_id: string;
      scopes: string[];
      expires_at: string | null;
      revoked_at: string | null;
    }[]
  >`
    SELECT id, organization_id, agent_id, user_id, scopes, expires_at, revoked_at
    FROM api_keys WHERE key_hash=${sha256(token)} LIMIT 1`;
  const row = rows[0];
  if (!row || row.revoked_at) {
    return c.json({ error: "Invalid API key", code: "invalid_api_key" }, 401);
  }
  if (row.expires_at && new Date(row.expires_at) <= new Date()) {
    return c.json({ error: "API key expired", code: "api_key_expired" }, 401);
  }
  c.set("apiKey", {
    id: row.id,
    organizationId: row.organization_id,
    agentId: row.agent_id,
    userId: row.user_id,
    scopes: row.scopes as ApiKeyScope[],
  });
  await sql`UPDATE api_keys SET last_used_at=now() WHERE id=${row.id}`;
  await next();
}

export function requireScope(scope: ApiKeyScope) {
  return async (c: Context, next: Next) => {
    if (!hasScope(c.get("apiKey"), scope)) {
      return c.json({ error: "Insufficient scope", code: "insufficient_scope" }, 403);
    }
    await next();
  };
}
