/** Real HTTP server/worker restart fixture, with scripted model and workspace boundaries. */
import assert from "node:assert/strict";
const database = new URL(process.env.DATABASE_URL ?? "");
assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(database.hostname));
assert.match(database.pathname, /^\/sdk_recovery_[a-f0-9]+$/);
assert.equal(process.env.AGENT_APPROVAL_SERVER_FIXTURE, "1");
// This rule lives only in the isolated HTTP fixture process.
const { rules } = await import("../quality/protect");
rules.push({
  id: "fixture-command",
  boundary: "tool",
  action: "approval",
  check: (text) => text.includes("npm install"),
});
const { sql } = await import("../../db");
const { registry } = await import("../../llm");
const { CodingToolRuntime } = await import("../../coding/tools");
CodingToolRuntime.prototype.run = async (name) => {
  if (name === "workspace_create")
    return JSON.stringify({ ok: true, data: { id: "restart-fixture-workspace" } });
  if (name === "command_run")
    return JSON.stringify({
      ok: false,
      error: { code: "approval_required", message: "Review restart fixture command." },
      data: { workspaceId: "restart-fixture-workspace" },
    });
  throw new Error("Unexpected workspace dispatch in restart fixture");
};
CodingToolRuntime.prototype.restoreWorkspace = async (_scope, id) =>
  id === "restart-fixture-workspace";
CodingToolRuntime.prototype.runApproved = async (_name, _args, ctx) => {
  await sql`INSERT INTO fixture_http_approval_effects(conversation_id) VALUES(${ctx.conversationId})`;
  return JSON.stringify({ ok: true, stdout: "Restart fixture applied once.", exitCode: 0 });
};
registry.register("custom", {
  chat: async (messages) => {
    if (messages.some((m) => m.role === "user" && m.content === "AQ rollback new run"))
      return { content: "Baseline after rollback.", toolCalls: [] };
    const results = messages.filter((message) => message.role === "tool");
    const call = (name: string, args: Record<string, unknown>) => ({
      id: crypto.randomUUID(),
      name,
      arguments: args,
    });
    if (!results.length) return { content: "", toolCalls: [call("workspace_create", {})] };
    if (results.length === 1)
      return { content: "", toolCalls: [call("command_run", { command: "npm install" })] };
    assert.equal(JSON.parse(results.at(-1)!.content).ok, true);
    return { content: "Recovered after a full server and worker restart.", toolCalls: [] };
  },
});
const endpoint = (await import("../../index")).default;
await import("../main");
const server = Bun.serve({
  ...endpoint,
  hostname: "127.0.0.1",
  port: 0,
  fetch(request, server) {
    if (
      new URL(request.url).pathname === "/fixture/drain" &&
      request.method === "POST" &&
      request.headers.get("Authorization") === "Bearer " + process.env.AGENT_APPROVAL_CONTROL_TOKEN
    ) {
      setTimeout(() => process.emit("SIGTERM"), 25);
      return Response.json({ draining: true });
    }
    return endpoint.fetch(request, server);
  },
});
process.stdout.write(`approval_server_ready:${server.port}\n`);
