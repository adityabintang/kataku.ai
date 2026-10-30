import { createHmac, timingSafeEqual } from "node:crypto";
import type { GitCredentials } from "./coding/types";
import { config } from "./config";
import { decryptSecret, encryptSecret, randomToken } from "./crypto";
import { sql } from "./db";

const API = "https://api.github.com";
const WEB = "https://github.com";
const STATE_TTL_MS = 10 * 60_000;
const REFRESH_SKEW_MS = 60_000;

export const githubEnabled = () =>
  Boolean(config.github.clientId && config.github.clientSecret && config.github.appSlug);

export const installUrl = () => `${WEB}/apps/${config.github.appSlug}/installations/new`;
const callbackUrl = () => `${config.publicUrl}/api/github/callback`;

export class GithubError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

// ---------- OAuth state (binds the callback to the logged-in user, blocks CSRF) ----------

function sign(payload: string): string {
  return createHmac("sha256", config.sessionSecret)
    .update(`github-oauth:${payload}`)
    .digest("base64url");
}

export function createState(userId: string, now = Date.now()): string {
  const payload = `${userId}.${now + STATE_TTL_MS}.${randomToken(8)}`;
  return `${Buffer.from(payload).toString("base64url")}.${sign(payload)}`;
}

export function verifyState(state: string, userId: string, now = Date.now()): boolean {
  const [body, sig] = state.split(".");
  if (!body || !sig) return false;
  const payload = Buffer.from(body, "base64url").toString("utf8");
  const expected = Buffer.from(sign(payload));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return false;
  const [uid, exp] = payload.split(".");
  return uid === userId && Number(exp) > now;
}

export function authorizeUrl(state: string): string {
  const q = new URLSearchParams({
    client_id: config.github.clientId,
    redirect_uri: callbackUrl(),
    state,
  });
  return `${WEB}/login/oauth/authorize?${q}`;
}

// ---------- Token exchange and storage ----------

interface Tokens {
  accessToken: string;
  refreshToken: string | null;
  accessExpiresAt: Date | null;
  refreshExpiresAt: Date | null;
}

async function tokenRequest(params: Record<string, string>): Promise<Tokens> {
  const res = await fetch(`${WEB}/login/oauth/access_token`, {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({
      client_id: config.github.clientId,
      client_secret: config.github.clientSecret,
      ...params,
    }),
  });
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok || data.error || !data.access_token) {
    throw new GithubError(
      res.status,
      data.error_description ?? data.error ?? "Token request failed",
    );
  }
  const at = (secs: unknown) =>
    Number(secs) > 0 ? new Date(Date.now() + Number(secs) * 1000) : null;
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token ?? null,
    accessExpiresAt: at(data.expires_in),
    refreshExpiresAt: at(data.refresh_token_expires_in),
  };
}

export const exchangeCode = (code: string) => tokenRequest({ code, redirect_uri: callbackUrl() });

async function ghFetch(token: string, path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${API}${path}`, {
    ...init,
    headers: {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "kataku",
      Authorization: `Bearer ${token}`,
      ...(init.headers ?? {}),
    },
  });
}

async function ghJson<T>(token: string, path: string): Promise<T> {
  const res = await ghFetch(token, path);
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new GithubError(res.status, data.message ?? `GitHub error ${res.status}`);
  return data as T;
}

export async function fetchViewer(token: string): Promise<{ id: number; login: string }> {
  const u = await ghJson<{ id: number; login: string }>(token, "/user");
  return { id: u.id, login: u.login };
}

export async function saveConnection(
  userId: string,
  viewer: { id: number; login: string },
  t: Tokens,
): Promise<void> {
  const access = encryptSecret(t.accessToken);
  const refresh = t.refreshToken ? encryptSecret(t.refreshToken) : null;
  await sql`
    INSERT INTO github_connections
      (user_id, github_user_id, github_login, access_token_enc, refresh_token_enc, access_expires_at, refresh_expires_at)
    VALUES
      (${userId}, ${viewer.id}, ${viewer.login}, ${access}, ${refresh}, ${t.accessExpiresAt}, ${t.refreshExpiresAt})
    ON CONFLICT (user_id) DO UPDATE SET
      github_user_id = EXCLUDED.github_user_id,
      github_login = EXCLUDED.github_login,
      access_token_enc = EXCLUDED.access_token_enc,
      refresh_token_enc = EXCLUDED.refresh_token_enc,
      access_expires_at = EXCLUDED.access_expires_at,
      refresh_expires_at = EXCLUDED.refresh_expires_at,
      updated_at = now()`;
}

export async function deleteConnection(userId: string): Promise<void> {
  await sql`DELETE FROM github_connections WHERE user_id = ${userId}`;
}

export async function revokeGrant(token: string): Promise<void> {
  const basic = Buffer.from(`${config.github.clientId}:${config.github.clientSecret}`).toString(
    "base64",
  );
  await fetch(`${API}/applications/${config.github.clientId}/grant`, {
    method: "DELETE",
    headers: {
      Accept: "application/vnd.github+json",
      "User-Agent": "kataku",
      Authorization: `Basic ${basic}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ access_token: token }),
  }).catch(() => undefined);
}

const refreshing = new Map<string, Promise<string | null>>();

export interface Connection {
  login: string;
  githubUserId: number;
  token: string;
}

/** Returns a usable token, refreshing it when close to expiry. Null when not connected or the grant is dead. */
export async function getConnection(userId: string): Promise<Connection | null> {
  const rows = await sql<any[]>`SELECT * FROM github_connections WHERE user_id = ${userId} LIMIT 1`;
  const r = rows[0];
  if (!r) return null;
  const base = { login: r.github_login as string, githubUserId: Number(r.github_user_id) };
  const expiring =
    r.access_expires_at && new Date(r.access_expires_at).getTime() - Date.now() < REFRESH_SKEW_MS;
  if (!expiring) return { ...base, token: decryptSecret(r.access_token_enc) };
  if (!r.refresh_token_enc) {
    await deleteConnection(userId);
    return null;
  }
  let pending = refreshing.get(userId);
  if (!pending) {
    pending = (async () => {
      try {
        const t = await tokenRequest({
          grant_type: "refresh_token",
          refresh_token: decryptSecret(r.refresh_token_enc),
        });
        await saveConnection(userId, { id: base.githubUserId, login: base.login }, t);
        return t.accessToken;
      } catch {
        await deleteConnection(userId);
        return null;
      } finally {
        refreshing.delete(userId);
      }
    })();
    refreshing.set(userId, pending);
  }
  const token = await pending;
  return token ? { ...base, token } : null;
}

export async function getGitCredentials(userId: string): Promise<GitCredentials | null> {
  if (!githubEnabled()) return null;
  const c = await getConnection(userId);
  if (!c) return null;
  return {
    token: c.token,
    login: c.login,
    email: `${c.githubUserId}+${c.login}@users.noreply.github.com`,
  };
}

// ---------- Repository discovery ----------

const NAME_RE = /^[A-Za-z0-9_.-]{1,100}$/;
export const isRepoName = (s: string) => NAME_RE.test(s) && s !== "." && s !== "..";

export interface RepoSummary {
  id: number;
  fullName: string;
  owner: string;
  name: string;
  private: boolean;
  defaultBranch: string;
  canPush: boolean;
  pushedAt: string | null;
}

export async function listRepos(
  token: string,
): Promise<{ repos: RepoSummary[]; installations: number }> {
  const inst = await ghJson<{ installations: { id: number }[] }>(
    token,
    "/user/installations?per_page=100",
  );
  const repos: RepoSummary[] = [];
  for (const i of inst.installations.slice(0, 20)) {
    for (let page = 1; page <= 5; page++) {
      const d = await ghJson<{ repositories: any[] }>(
        token,
        `/user/installations/${i.id}/repositories?per_page=100&page=${page}`,
      );
      for (const r of d.repositories) {
        repos.push({
          id: r.id,
          fullName: r.full_name,
          owner: r.owner.login,
          name: r.name,
          private: Boolean(r.private),
          defaultBranch: r.default_branch,
          canPush: Boolean(r.permissions?.push),
          pushedAt: r.pushed_at ?? null,
        });
      }
      if (d.repositories.length < 100) break;
    }
  }
  repos.sort((a, b) => (b.pushedAt ?? "").localeCompare(a.pushedAt ?? ""));
  return { repos, installations: inst.installations.length };
}

export async function listBranches(token: string, owner: string, repo: string): Promise<string[]> {
  const d = await ghJson<{ name: string }[]>(
    token,
    `/repos/${owner}/${repo}/branches?per_page=100`,
  );
  return d.map((b) => b.name);
}

/** Extracts owner/repo from an HTTPS github.com URL, or null for any other host or shape. */
export function parseGithubRepoUrl(url: string): { owner: string; repo: string } | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.hostname.toLowerCase() !== "github.com") return null;
  if (u.username || u.password) return null;
  const m = /^\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(u.pathname);
  if (!m || !isRepoName(m[1]!) || !isRepoName(m[2]!)) return null;
  return { owner: m[1]!, repo: m[2]! };
}
