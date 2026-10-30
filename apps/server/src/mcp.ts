import {
  addMemory,
  deleteMemory,
  getMemory,
  listMemory,
  type MemoryScope,
  mapMemoryEntryExternal,
  searchMemory,
  validateMemoryContent,
} from "./memory";

export const MCP_PROTOCOL_VERSION = "2024-11-05";
export const MEMORY_TOOLS = [
  {
    name: "memory_list",
    description: "List the most recent memory entries for this agent and its owner.",
    inputSchema: {
      type: "object",
      properties: {
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 100,
          description: "Max entries (default 50).",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "memory_search",
    description: "Search memory entries whose content contains the query text.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Text to find in memory content." },
        limit: { type: "integer", minimum: 1, maximum: 100 },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "memory_get",
    description: "Get one memory entry by id.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string", description: "Memory entry id (uuid)." } },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "memory_add",
    description: "Save a new memory entry for this agent and its owner.",
    inputSchema: {
      type: "object",
      properties: { content: { type: "string", description: "Fact to remember." } },
      required: ["content"],
      additionalProperties: false,
    },
  },
  {
    name: "memory_delete",
    description: "Delete one memory entry by id. Returns deleted: false when not found.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string", description: "Memory entry id (uuid)." } },
      required: ["id"],
      additionalProperties: false,
    },
  },
] as const;

const REQUIRED_SCOPE: Record<string, "memory:read" | "memory:write" | "memory:delete"> = {
  memory_list: "memory:read",
  memory_search: "memory:read",
  memory_get: "memory:read",
  memory_add: "memory:write",
  memory_delete: "memory:delete",
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isNotification(req: { id?: unknown }): boolean {
  return req.id === undefined || req.id === null;
}

function errorResponse(id: unknown, code: number, message: string) {
  return { jsonrpc: "2.0" as const, id: id ?? null, error: { code, message } };
}
function resultResponse(id: unknown, result: unknown) {
  return { jsonrpc: "2.0" as const, error: undefined, id: id ?? null, result };
}
function toolText(payload: unknown, isError = false) {
  return { content: [{ type: "text", text: JSON.stringify(payload) }], isError };
}

export async function handleMcpMessage(body: unknown, scope: MemoryScope & { scopes: string[] }) {
  const req = (body ?? {}) as { jsonrpc?: string; id?: unknown; method?: string; params?: any };
  if (isNotification(req)) return null;
  if (typeof req.method !== "string") {
    return errorResponse(req.id, -32600, "Invalid Request: method is required");
  }
  switch (req.method) {
    case "initialize":
      return resultResponse(req.id, {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: "kataku-memory", version: "1.0.0" },
      });
    case "ping":
      return resultResponse(req.id, {});
    case "tools/list":
      return resultResponse(req.id, { tools: MEMORY_TOOLS });
    case "tools/call": {
      const name: unknown = req.params?.name;
      const args: Record<string, unknown> = req.params?.arguments ?? {};
      const required = typeof name === "string" ? REQUIRED_SCOPE[name] : undefined;
      if (!required)
        return resultResponse(req.id, toolText({ error: `Unknown tool: ${String(name)}` }, true));
      if (!scope.scopes.includes(required)) {
        return resultResponse(
          req.id,
          toolText({ error: `Insufficient scope: requires ${required}` }, true),
        );
      }
      try {
        switch (name) {
          case "memory_list": {
            const rows = await listMemory(scope, Number(args.limit ?? 50));
            return resultResponse(req.id, toolText({ memory: rows.map(mapMemoryEntryExternal) }));
          }
          case "memory_search": {
            const query = String(args.query ?? "");
            if (!query.trim())
              return resultResponse(req.id, toolText({ error: "query is required" }, true));
            const rows = await searchMemory(scope, query, Number(args.limit ?? 50));
            return resultResponse(
              req.id,
              toolText({ query, memory: rows.map(mapMemoryEntryExternal) }),
            );
          }
          case "memory_get": {
            const id = String(args.id ?? "");
            if (!UUID_RE.test(id))
              return resultResponse(req.id, toolText({ error: "id must be a uuid" }, true));
            const row = await getMemory(scope, id);
            if (!row) return resultResponse(req.id, toolText({ error: "Memory not found" }, true));
            return resultResponse(req.id, toolText({ memory: mapMemoryEntryExternal(row) }));
          }
          case "memory_add": {
            const content = validateMemoryContent(args.content);
            if (!content)
              return resultResponse(
                req.id,
                toolText({ error: "content must be 1-10000 characters" }, true),
              );
            const row = await addMemory(scope, content);
            return resultResponse(req.id, toolText({ memory: mapMemoryEntryExternal(row!) }));
          }
          case "memory_delete": {
            const id = String(args.id ?? "");
            if (!UUID_RE.test(id))
              return resultResponse(req.id, toolText({ error: "id must be a uuid" }, true));
            const deleted = await deleteMemory(scope, id);
            return resultResponse(req.id, toolText({ deleted, id }));
          }
        }
      } catch (e) {
        return resultResponse(
          req.id,
          toolText({ error: e instanceof Error ? e.message : "Memory tool failed" }, true),
        );
      }
      return resultResponse(req.id, toolText({ error: `Unknown tool: ${String(name)}` }, true));
    }
    default:
      return errorResponse(req.id, -32601, `Method not found: ${req.method}`);
  }
}
