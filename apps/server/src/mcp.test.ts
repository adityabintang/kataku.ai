import { beforeEach, describe, expect, mock, test } from "bun:test";

const store = new Map<string, TestRow>();
const inserted: string[] = [];

type TestRow = {
  id: string;
  organization_id: string;
  agent_id: string;
  user_id: string;
  content: string;
  created_at: string;
};

const validScopeRow = {
  organization_id: "11111111-1111-1111-1111-111111111111",
  agent_id: "22222222-2222-2222-2222-222222222222",
  user_id: "33333333-3333-3333-3333-333333333333",
};

function listRows(limit: number) {
  const rows = [...store.values()].filter(
    (r) => r.agent_id === validScopeRow.agent_id && r.user_id === validScopeRow.user_id,
  );
  const sorted = rows.sort((a, b) => (b.created_at > a.created_at ? 1 : -1));
  return sorted.slice(0, limit);
}

function fakeSql(parts: TemplateStringsArray, ...values: unknown[]) {
  const text = parts.join("?");
  if (/INSERT\s+INTO\s+memory_entries/i.test(text)) {
    const [organizationId, agentId, userId, content] = values as string[];
    const now = new Date().toISOString();
    const id = `10000000-0000-4000-8000-${String(store.size + 1).padStart(12, "0")}`;
    const row: TestRow = {
      id,
      organization_id: organizationId,
      agent_id: agentId,
      user_id: userId,
      content,
      created_at: now,
    };
    inserted.push(id);
    store.set(id, row);
    return Promise.resolve([row]);
  }
  if (/DELETE\s+FROM\s+memory_entries/i.test(text)) {
    const id = values[values.length - 1] as string;
    const deleted = store.delete(id);
    return Promise.resolve(deleted ? [{ id }] : []);
  }
  if (/ILIKE/i.test(text)) {
    const pattern = values[values.length - 2] as string;
    const limit = (values[values.length - 1] as number) || 50;
    const needle = pattern.slice(1, -1);
    return Promise.resolve(listRows(limit).filter((r) => r.content.includes(needle)));
  }
  if (/LIMIT 1/i.test(text)) {
    const id = values[values.length - 1] as string;
    const found = store.get(id);
    return Promise.resolve(found ? [found] : []);
  }
  const limit = Math.trunc(values[values.length - 1] as number) || 50;
  return Promise.resolve(listRows(limit));
}

const fakeDb = Object.assign(fakeSql, {
  begin: async (fn: (tx: typeof fakeSql) => unknown) => fn(fakeSql),
});

void mock.module("./db", () => ({
  sql: fakeDb,
  withTenant: async (_org: string, _user: string, fn: (tx: unknown) => unknown) => fn(fakeDb),
}));

const { handleMcpMessage, isNotification } = await import("./mcp");
const { DEFAULT_API_KEY_SCOPES, generateApiKey, hasScope, parseApiKeyScopes } = await import(
  "./api-key"
);
const { clampLimit, validateMemoryContent } = await import("./memory");

const readScope = {
  organizationId: validScopeRow.organization_id,
  agentId: validScopeRow.agent_id,
  userId: validScopeRow.user_id,
};
const fullScopes = [...DEFAULT_API_KEY_SCOPES];
const readOnlyScopes = ["memory:read"];

function textPayload(res: unknown, index = 0) {
  const r = res as { result?: { content?: { text: string }[] } } | null;
  return JSON.parse(r?.result?.content?.[index]?.text ?? "{}");
}

beforeEach(() => {
  store.clear();
  inserted.length = 0;
});

describe("handleMcpMessage", () => {
  test("initialize returns protocol version and server info", async () => {
    const res = await handleMcpMessage(
      { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
      { ...readScope, scopes: fullScopes },
    );
    expect((res as { result?: { protocolVersion?: string } } | null)?.result?.protocolVersion).toBe(
      "2024-11-05",
    );
    expect(
      (res as { result?: { serverInfo?: { name?: string } } } | null)?.result?.serverInfo?.name,
    ).toBe("kataku-memory");
  });

  test("tools/list returns five memory tools", async () => {
    const res = await handleMcpMessage(
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      { ...readScope, scopes: fullScopes },
    );
    const names = (
      (res as { result?: { tools?: { name: string }[] } } | null)?.result?.tools ?? []
    ).map((tool) => tool.name);
    expect(names).toEqual([
      "memory_list",
      "memory_search",
      "memory_get",
      "memory_add",
      "memory_delete",
    ]);
  });

  test("ping returns an empty result and notifications return null", async () => {
    const ping = await handleMcpMessage(
      { jsonrpc: "2.0", id: 3, method: "ping" },
      { ...readScope, scopes: fullScopes },
    );
    expect((ping as { result?: unknown } | null)?.result).toEqual({});
    const notification = await handleMcpMessage(
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { ...readScope, scopes: fullScopes },
    );
    expect(notification).toBeNull();
    expect(isNotification({})).toBe(true);
  });

  test("unknown method returns -32601 and missing method returns -32600", async () => {
    const unknown = await handleMcpMessage(
      { jsonrpc: "2.0", id: 4, method: "unknown" },
      { ...readScope, scopes: fullScopes },
    );
    expect((unknown as { error?: { code?: number } } | null)?.error?.code).toBe(-32601);
    const invalid = await handleMcpMessage(
      { jsonrpc: "2.0", id: 5 },
      { ...readScope, scopes: fullScopes },
    );
    expect((invalid as { error?: { code?: number } } | null)?.error?.code).toBe(-32600);
  });

  test("unknown tool returns isError true", async () => {
    const res = await handleMcpMessage(
      { jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "x", arguments: {} } },
      { ...readScope, scopes: fullScopes },
    );
    expect((res as { result?: { isError?: boolean } } | null)?.result?.isError).toBe(true);
  });

  test("scope denial blocks write and delete but allows read", async () => {
    const denied = await handleMcpMessage(
      {
        jsonrpc: "2.0",
        id: 7,
        method: "tools/call",
        params: { name: "memory_add", arguments: { content: "halo" } },
      },
      { ...readScope, scopes: readOnlyScopes },
    );
    expect((denied as { result?: { isError?: boolean } } | null)?.result?.isError).toBe(true);
    const listed = await handleMcpMessage(
      {
        jsonrpc: "2.0",
        id: 8,
        method: "tools/call",
        params: { name: "memory_list", arguments: { limit: 5 } },
      },
      { ...readScope, scopes: readOnlyScopes },
    );
    expect((listed as { result?: { isError?: boolean } } | null)?.result?.isError ?? false).toBe(
      false,
    );
  });

  test("memory CRUD roundtrip", async () => {
    const scope = { ...readScope, scopes: fullScopes };
    const added = await handleMcpMessage(
      {
        jsonrpc: "2.0",
        id: 9,
        method: "tools/call",
        params: { name: "memory_add", arguments: { content: "Halo dunia" } },
      },
      scope,
    );
    const addedId = String(textPayload(added).memory?.id ?? "");
    expect(addedId).not.toBe("");

    const listed = await handleMcpMessage(
      {
        jsonrpc: "2.0",
        id: 10,
        method: "tools/call",
        params: { name: "memory_list", arguments: { limit: 10 } },
      },
      scope,
    );
    expect(textPayload(listed).memory ?? []).toHaveLength(1);

    const searched = await handleMcpMessage(
      {
        jsonrpc: "2.0",
        id: 11,
        method: "tools/call",
        params: { name: "memory_search", arguments: { query: "Halo" } },
      },
      scope,
    );
    expect(textPayload(searched).memory?.[0]?.content).toBe("Halo dunia");

    const got = await handleMcpMessage(
      {
        jsonrpc: "2.0",
        id: 12,
        method: "tools/call",
        params: { name: "memory_get", arguments: { id: addedId } },
      },
      scope,
    );
    expect(textPayload(got).memory?.content).toBe("Halo dunia");

    const deleted = await handleMcpMessage(
      {
        jsonrpc: "2.0",
        id: 13,
        method: "tools/call",
        params: { name: "memory_delete", arguments: { id: addedId } },
      },
      scope,
    );
    expect(textPayload(deleted).deleted).toBe(true);

    const afterDelete = await handleMcpMessage(
      {
        jsonrpc: "2.0",
        id: 14,
        method: "tools/call",
        params: { name: "memory_get", arguments: { id: addedId } },
      },
      scope,
    );
    expect((afterDelete as { result?: { isError?: boolean } } | null)?.result?.isError).toBe(true);
  });

  test("validation rejects missing query, non-uuid id, and bad content", async () => {
    const scope = { ...readScope, scopes: fullScopes };
    const noQuery = await handleMcpMessage(
      {
        jsonrpc: "2.0",
        id: 15,
        method: "tools/call",
        params: { name: "memory_search", arguments: { query: " " } },
      },
      scope,
    );
    expect((noQuery as { result?: { isError?: boolean } } | null)?.result?.isError).toBe(true);
    const badId = await handleMcpMessage(
      {
        jsonrpc: "2.0",
        id: 16,
        method: "tools/call",
        params: { name: "memory_get", arguments: { id: "abc" } },
      },
      scope,
    );
    expect((badId as { result?: { isError?: boolean } } | null)?.result?.isError).toBe(true);
    const badContent = await handleMcpMessage(
      {
        jsonrpc: "2.0",
        id: 17,
        method: "tools/call",
        params: { name: "memory_add", arguments: { content: "   " } },
      },
      scope,
    );
    expect((badContent as { result?: { isError?: boolean } } | null)?.result?.isError).toBe(true);
  });
});

describe("API key helpers", () => {
  test("defaults and validation", () => {
    expect(parseApiKeyScopes(undefined)).toEqual(fullScopes);
    expect(parseApiKeyScopes(["memory:read", "memory:read"])).toEqual(["memory:read"]);
    expect(parseApiKeyScopes(["bad"])).toBeNull();
    expect(parseApiKeyScopes([])).toBeNull();
    expect(hasScope({ scopes: ["memory:read"] }, "memory:read")).toBe(true);
    expect(hasScope({ scopes: ["memory:read"] }, "memory:write")).toBe(false);
  });

  test("generated key is kat_ prefixed and hashes consistently", () => {
    const key = generateApiKey();
    expect(key.token.startsWith("kat_")).toBe(true);
    expect(key.prefix).toBe(key.token.slice(0, 12));
    expect(key.hash).toHaveLength(64);
    expect(key.hash).not.toContain(key.token);
  });

  test("memory validation helpers", () => {
    expect(validateMemoryContent("  halo  ")).toBe("halo");
    expect(validateMemoryContent("   ")).toBeNull();
    expect(validateMemoryContent(123)).toBeNull();
    expect(clampLimit(undefined)).toBe(50);
    expect(clampLimit(2.8)).toBe(2);
    expect(clampLimit(200)).toBe(100);
    expect(clampLimit(-1)).toBe(1);
  });
});
