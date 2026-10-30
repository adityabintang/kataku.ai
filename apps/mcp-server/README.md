# @kataku/mcp-server

Stdio MCP bridge that proxies memory tools to a running kataku.ai server. Local MCP clients (Claude Desktop, Cursor, VS Code Copilot) launch this process; each JSON-RPC line on stdin is forwarded to `POST /mcp` on the server with a per-agent API key, so the tools always act on that agent's memory for its owner.

## Run

```powershell
$env:KATAKU_API_URL = "http://localhost:3001"
$env:KATAKU_API_KEY = "kat_..."
bun run start
```

## Client config example (stdio)

```json
{
  "mcpServers": {
    "kataku-memory": {
      "command": "bun",
      "args": ["run", "E:/kataku.ai/apps/mcp-server/src/index.ts"],
      "env": {
        "KATAKU_API_URL": "http://localhost:3001",
        "KATAKU_API_KEY": "kat_..."
      }
    }
  }
}
```

Tools: `memory_list`, `memory_search`, `memory_get`, `memory_add`, `memory_delete`. Access is limited by the scopes chosen when the key was created (`memory:read`, `memory:write`, `memory:delete`).

For clients that support remote MCP directly, skip this bridge and point them at `POST <server>/mcp` with header `Authorization: Bearer <api key>`.

Never commit a real API key. Keys are shown once in the dashboard and stored on the server only as a SHA-256 hash.
