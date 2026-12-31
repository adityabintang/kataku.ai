import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { strFromU8, unzipSync } from "fflate";
import postgres from "postgres";

const baseUrl = new URL(process.env.DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/kataku");
assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(baseUrl.hostname));
const name = `artifact_smoke_${randomUUID().replaceAll("-", "")}`;
const memoryRepository = process.env.ARTIFACT_SMOKE_MEMORY_REPOSITORY === "1";
assert.ok(!memoryRepository || process.env.ARTIFACT_SMOKE_DAYTONA !== "1", "Choose memory or real Daytona fixture");
const daytonaKey = memoryRepository ? "memory-fixture-only" : process.env.ARTIFACT_SMOKE_DAYTONA === "1" ? process.env.DAYTONA_API_KEY : undefined;
if (process.env.ARTIFACT_SMOKE_DAYTONA === "1") assert.ok(daytonaKey, "DAYTONA_API_KEY is required");
const root = postgres(baseUrl.href, { max: 1, onnotice: () => {} });
const [liveModel] = process.env.ARTIFACT_SMOKE_LIVE_MODEL === "1" ? await root<{
  model_config: { provider: string; model: string; baseUrl: string };
  encrypted_key: string;
}[]>`
  SELECT a.model_config,k.encrypted_key FROM agents a JOIN llm_credentials k ON k.organization_id=a.organization_id
    AND k.provider=a.model_config->>'provider' AND (k.agent_id=a.id OR k.agent_id IS NULL)
  WHERE a.model_config->>'provider'='custom' AND a.model_config->>'baseUrl' LIKE 'https://api.cloudflare.com/%'
  ORDER BY k.created_at DESC LIMIT 1` : [];
if (process.env.ARTIFACT_SMOKE_LIVE_MODEL === "1") {
  assert.ok(liveModel && process.env.ENCRYPTION_KEY && process.env.ARTIFACT_SMOKE_BROWSER, "A configured Cloudflare model and browser are required");
}
await root`CREATE DATABASE ${root(name)}`;
let close: (() => Promise<void>) | undefined;
try {
  baseUrl.pathname = `/${name}`;
  process.env.DATABASE_URL = baseUrl.href;
  if (!liveModel) process.env.ENCRYPTION_KEY = randomBytes(32).toString("base64");
  process.env.PROJECT_R2_BUCKET = "";
  process.env.PROJECT_R2_ENDPOINT = "";
  process.env.PROJECT_R2_ACCESS_KEY_ID = "";
  process.env.PROJECT_R2_SECRET_ACCESS_KEY = "";
  process.env.DAYTONA_API_KEY = "";
  const migration = postgres(baseUrl.href, { max: 1, onnotice: () => {} });
  for (const file of (await readdir("migrations")).sort()) {
    await migration.unsafe(await readFile(`migrations/${file}`, "utf8"));
  }
  await migration.unsafe(await readFile("migrations/014_chat_artifacts.sql", "utf8"));
  await migration.end();

  const { sql } = await import("./db");
  close = () => sql.end();
  const { encryptSecret, sha256 } = await import("./crypto");
  const { registry } = await import("./llm");
  // This fixture asserts synchronous HTTP responses and does not start a worker.
  const { agentRuntimeConfig } = await import("./agent-runtime/config");
  agentRuntimeConfig.enabled = false;
  const endpoint = (await import("./index")).default;
  const accounts = await sql<{ id: string }[]>`INSERT INTO users(email) VALUES('first@example.test'),('second@example.test') RETURNING id`;
  const orgs = await sql<{ id: string }[]>`INSERT INTO organizations(name) VALUES('First'),('Second') RETURNING id`;
  const user = accounts[0]!.id, other = accounts[1]!.id, org = orgs[0]!.id, anotherOrg = orgs[1]!.id;
  await sql`INSERT INTO organization_members(user_id,organization_id,role) VALUES(${user},${org},'owner'),(${other},${org},'member'),(${user},${anotherOrg},'owner')`;
  await sql`INSERT INTO sessions(user_id,token_hash,expires_at) VALUES(${user},${sha256("primary-smoke")},now()+interval '1 hour'),(${other},${sha256("secondary-smoke")},now()+interval '1 hour')`;
  const [agent] = await sql<{ id: string }[]>`INSERT INTO agents(organization_id,owner_user_id,name,model_config)
    VALUES(${org},${user},'Smoke',${sql.json({ provider: "openai", model: "gpt-5-mini" })}) RETURNING id`;
  const agentId = agent!.id;
  await sql`INSERT INTO llm_credentials(organization_id,agent_id,provider,encrypted_key) VALUES(${org},${agentId},'openai',${encryptSecret("fixture")})`;
  const request = async (path: string, data?: object, token = "primary-smoke", organizationId = org) => endpoint.fetch(new Request(`http://local${path}`, {
    method: data ? "POST" : "GET",
    headers: { Authorization: `Bearer ${token}`, "X-Organization-Id": organizationId, "Content-Type": "application/json" },
    body: data ? JSON.stringify(data) : undefined,
  }));
  const json = async (path: string, data?: object) => {
    const res = await request(path, data);
    const body = await res.json() as any;
    assert.ok(res.ok, `${res.status} ${JSON.stringify(body)}`);
    return body;
  };
  const call = (name: string, args: Record<string, unknown>) => ({ content: "", toolCalls: [{ id: randomUUID(), name, arguments: args }] });
  let baseRevisionId: string;
  let sawPinnedContext = 0;
  let resumedRepoTurns = 0;
  const openAI = registry.get("openai");
  const originalFetch = globalThis.fetch;
  const effortPayloads: any[] = [];
  try {
    globalThis.fetch = (async (_input, init) => {
      effortPayloads.push(JSON.parse(String(init?.body)));
      return Response.json({ choices: [{ message: { content: "OK" } }] });
    }) as typeof fetch;
    for (const [model, effort, base] of [
      ["gpt-5-mini", "high", undefined],
      ["gpt-5-mini", "auto", undefined],
      ["gpt-4.1", "high", undefined],
      ["gpt-5-mini", "high", "https://example.test/v1"],
    ] as const) {
      await openAI.chat([], [], "fixture", model, base, { reasoningEffort: effort });
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.deepEqual(effortPayloads.map((payload) => payload.reasoning_effort), ["high", undefined, undefined, undefined]);
  registry.register("openai", {
    chat: async (messages, tools, _key, model, _url, options) => {
      const last = messages.at(-1)!;
      const stackTool = tools.find((tool) => tool.name.includes("stack"));
      if (stackTool) {
        const migration = last.content.includes("Choose the destination stack for a migration");
        return call(stackTool.name, { stack: {
          profile: migration ? "vanilla" : "html", label: "HTML", language: "javascript", styling: "css",
          packageManager: migration ? "npm" : "none", applicationType: "web",
        } });
      }
      const userText = messages.filter((message) => message.role === "user").at(-1)!.content;
      if (userText === "Browser clarification answer") {
        return { content: "Browser clarification resumed.", toolCalls: [] };
      }
      if (userText === "Browser stop" || userText === "Browser reconnect") {
        assert.ok(options?.onText);
        const prefix = userText === "Browser stop" ? "Stop fixture pending." : "Reconnect fixture pending.";
        const final = userText === "Browser stop" ? "STOP FIXTURE MUST NOT COMPLETE" : "Reconnect fixture completed.";
        await options.onText(prefix);
        for (let tick = 0; tick < 30; tick++) {
          options.signal?.throwIfAborted();
          await Bun.sleep(150);
        }
        options.signal?.throwIfAborted();
        await options.onText(final);
        return { content: final, toolCalls: [] };
      }
      if (userText === "Streaming answer") {
        assert.ok(options?.onText);
        await options.onText("Bagian pertama.");
        await Bun.sleep(1700);
        await options.onText(" Bagian akhir.");
        return { content: "Bagian pertama. Bagian akhir.", toolCalls: [] };
      }
      if (/^\/migrate confirm /.test(userText) && last.role === "user") {
        return call("apply_patch", { ops: [{ path: "index.html", type: "replace", oldText: "<title>Smoke</title>", newText: "<title>Migrated</title>" }] });
      }
      if (userText.startsWith("Repository ")) {
        const reply = userText.slice("Repository ".length);
        if (reply === "read") {
          assert.ok(tools.some((tool) => tool.name === "file_read"));
          assert.ok(!tools.some((tool) => tool.name === "apply_patch"));
          if (last.role === "user") return call("file_read", { path: "fixture.ts" });
          assert.match(last.content, /export const fixture = 2/);
          return { content: "File read in Plan", toolCalls: [] };
        }
        assert.equal(model, "gpt-5-mini");
        assert.equal(options?.reasoningEffort, "high");
        if (reply === "first" && last.role === "user") {
          return call("workspace_create", { repositoryUrl: "https://github.com/octocat/Hello-World" });
        }
        if (last.name === "workspace_create") assert.ok(JSON.parse(last.content).ok, last.content);
        if (last.name === "apply_patch") {
          assert.ok(JSON.parse(last.content).ok, last.content);
          resumedRepoTurns++;
          return { content: "Repository updated", toolCalls: [] };
        }
        const ops = reply === "first"
          ? [{ type: "write", path: "fixture.ts", content: "export const fixture = 1;\n" },
             { type: "write", path: "remove.txt", content: "temporary fixture\n" },
             { type: "write", path: ".env", content: "FIXTURE=example\n" }]
          : reply === "second"
            ? [{ type: "replace", path: "fixture.ts", oldText: "fixture = 1", newText: "fixture = 2" },
               { type: "delete", path: "remove.txt" }]
            : reply === "expire"
              ? [{ type: "write", path: "expired.ts", content: "export const expired = true;\n" }]
              : [{ type: "write", path: "rejected.ts", content: "export const rejected = true;\n" }];
        return call("apply_patch", { ops });
      }
      if (userText === "Build PRD") {
        assert.equal(options?.reasoningEffort, "high");
        assert.ok(messages.some((message) => message.content.includes("# First PRD") && message.content.includes(baseRevisionId)));
        if (last.role === "user") sawPinnedContext++;
        if (!messages.some((message) => message.role === "tool") && tools.some((tool) => tool.name === "start_project")) {
          const setup = call("start_project", {});
          if (agentRuntimeConfig.runtime === "openai-agents")
            setup.toolCalls.push(...call("workspace_create", {}).toolCalls);
          return setup;
        }
        if (!messages.some((message) => message.role === "tool")) return { content: "Project available", toolCalls: [] };
        if (last.name === "start_project") {
          if (agentRuntimeConfig.runtime === "openai-agents")
            assert.ok(!tools.some((tool) => ["start_project", "workspace_create"].includes(tool.name)));
          assert.ok(JSON.parse(last.content).ok, last.content);
          if (agentRuntimeConfig.runtime === "openai-agents")
            return call("apply_patch", { path: "index.html", ops: [{ oldText: "before", newText: "after" }] });
        }
        if (last.name === "start_project" || (last.name === "apply_patch" && JSON.parse(last.content).error?.code === "invalid_input")) {
          return call("apply_patch", { ops: [{ path: "index.html", type: "write", content: "<!doctype html><title>Smoke</title><h1>First PRD</h1>" }] });
        }
        if (last.name === "apply_patch") assert.ok(JSON.parse(last.content).ok, last.content);
        return { content: "Project ready", toolCalls: [] };
      }
      if (last.role === "tool") return { content: last.content.includes("stale_revision") ? "Buka versi terbaru." : "Selesai", toolCalls: [] };
      if (userText === "PRD create") return call("save_document", { name: "prd.md", content: "# First PRD" });
      if (userText === "PRD revise") return call("save_document", { name: "prd.md", content: "# Second PRD", baseRevisionId });
      if (userText === "PRD stale") return call("save_document", { name: "prd.md", content: "# Stale PRD", baseRevisionId });
      if (userText === "Plan blocked") {
        assert.ok(!tools.some((tool) => ["schedule_task", "apply_patch", "command_run", "start_project"].includes(tool.name)));
        return call("schedule_task", { schedule: new Date().toISOString(), prompt: "Never scheduled" });
      }
      if (userText === "Single file") return call("save_output_file", { name: "sample.py", content: "print('hello')" });
      if (userText === "Invalid file") return call("save_output_file", { name: "../invalid.py", content: "print('invalid')" });
      if (userText === "Unclear") return {
        content: "",
        toolCalls: [...call("save_output_file", { name: "unexpected.py", content: "print('unexpected')" }).toolCalls,
          ...call("ask_clarification", { question: "File mana yang ingin diubah?" }).toolCalls],
      };
      return { content: "Jawaban umum", toolCalls: [] };
    },
  });

  const chat = (data: object) => json("/api/chat", { agentId, ...data });
  const general = await chat({ mode: "plan", content: "Pertanyaan umum" });
  assert.equal(general.message.content, "Jawaban umum");
  const conversationId = general.conversation.id;
  const plan = await chat({ mode: "plan", conversationId, content: "PRD create" });
  const first = plan.message.artifacts[0];
  baseRevisionId = first.revisionId;
  const revised = await chat({ mode: "plan", conversationId, content: "PRD revise", references: [baseRevisionId] });
  assert.equal(revised.message.artifacts[0].artifactId, first.artifactId);
  assert.equal(revised.message.artifacts[0].version, 2);
  const stale = await chat({ mode: "plan", conversationId, content: "PRD stale", references: [baseRevisionId] });
  assert.equal(stale.message.artifacts, undefined);
  assert.match(stale.message.content, /versi terbaru/);
  const old = await json(`/api/artifacts/revisions/${baseRevisionId}`);
  assert.equal(old.artifact.content, "# First PRD");
  assert.equal(await (await request(`/api/artifacts/revisions/${baseRevisionId}?download=1`)).text(), "# First PRD");
  for (const [token, organization] of [["secondary-smoke", org], ["primary-smoke", anotherOrg]]) {
    assert.equal((await request(`/api/artifacts/revisions/${baseRevisionId}`, undefined, token, organization)).status, 404);
    assert.deepEqual(await (await request("/api/artifacts", undefined, token, organization)).json(), { artifacts: [] });
  }
  const blocked = await chat({ mode: "plan", conversationId, content: "Plan blocked" });
  assert.equal(blocked.message.artifacts, undefined);
  assert.equal(await sql`SELECT id FROM scheduled_tasks`.then((rows) => rows.length), 0);
  const clarify = await chat({ mode: "agent", conversationId, content: "Unclear" });
  assert.equal(clarify.message.content, "File mana yang ingin diubah?");
  assert.equal(clarify.message.artifacts, undefined);
  if (agentRuntimeConfig.runtime === "openai-agents") {
    // This is an independent clarification fixture; end its durable waiting
    // run before starting unrelated build scenarios in the same conversation.
    await json(`/api/coding-runs/${clarify.codingRunId}/stop`, {});
    const stopped = await json(`/api/coding-runs/${clarify.codingRunId}`);
    assert.equal(stopped.status, "cancelled");
  }
  const unknownRef = await request("/api/chat", { agentId, conversationId, mode: "plan", content: "Missing reference", references: [randomUUID()] });
  assert.equal(unknownRef.status, 404);
  const sizeTest = await Promise.all(["one.txt", "two.txt", "three.txt"].map((name) => json("/api/artifacts", { name, content: "x".repeat(150000) })));
  const oversized = await request("/api/chat", { agentId, conversationId, mode: "plan", content: "Oversized context", references: sizeTest.map((result) => result.artifact.revisionId) });
  assert.equal(oversized.status, 413);

  const built = await chat({ mode: "agent", conversationId, content: "Build PRD", references: [baseRevisionId], reasoningEffort: "high" });
  assert.equal(built.conversation.id, conversationId);
  const run = await json(`/api/coding-runs/${built.codingRunId}/events`);
  if (agentRuntimeConfig.runtime === "openai-agents") {
    const ledger = await sql`SELECT tool_name,operation_key,status FROM agent_tool_executions WHERE run_id=${built.codingRunId}`;
    assert.equal(ledger.filter(row => row.tool_name === "start_project" && row.status === "completed").length, 1);
    assert.ok(!ledger.some(row => row.tool_name === "workspace_create"));
    assert.equal(ledger.filter(row => row.tool_name === "apply_patch" && row.status === "completed").length, 2);
    assert.ok(ledger.every(row => String(row.operation_key).startsWith(`${built.codingRunId}:`)));
  }
  assert.ok(built.message.artifacts?.some((artifact: any) => artifact.name === "index.html"), JSON.stringify(run));
  const project = await json(`/api/conversations/${conversationId}/project`);
  assert.ok(project.project);
  assert.equal(project.project.revision, 1, "Only the corrected patch should change the project");
  const zip = await request(`/api/conversations/${conversationId}/project/download`);
  assert.equal(zip.headers.get("content-type"), "application/zip");
  assert.match(strFromU8(unzipSync(new Uint8Array(await zip.arrayBuffer()))["index.html"]!), /First PRD/);
  await chat({ mode: "plan", conversationId, content: "/retry", references: [], reasoningEffort: "low" });
  assert.equal(sawPinnedContext, 2);
  const history = await json(`/api/conversations/${conversationId}/messages`);
  assert.equal(history.messages.findLast((message: any) => message.role === "user").reasoningEffort, "high");
  assert.equal(history.messages.findLast((message: any) => message.role === "user").references[0].revisionId, baseRevisionId);
  const planMigration = await chat({ mode: "plan", conversationId, content: "/migrate vanilla" });
  assert.match(planMigration.message.content, /mode Agent/);
  const proposedMigration = await chat({ mode: "agent", conversationId, content: "/migrate vanilla" });
  const migrationCommand = proposedMigration.message.content.match(/\/migrate confirm [a-f0-9]{8}/)?.[0];
  assert.ok(migrationCommand);
  const migrated = await chat({ mode: "agent", conversationId, content: migrationCommand });
  assert.match(migrated.message.content, /Migrasi ke/);
  assert.ok(migrated.message.artifacts.some((artifact: any) => artifact.name === "index.html" && artifact.version === 2));
  const updatedProject = await json(`/api/conversations/${conversationId}/project`);
  assert.equal(updatedProject.project.stack.profile, "vanilla");
  assert.ok((await json("/api/artifacts?query=prd&kind=document")).artifacts.some((artifact: any) => artifact.version === 2));
  const uploaded = await json("/api/artifacts", { name: "upload.md", content: "# Upload" });
  assert.equal(uploaded.artifact.name, "upload.md");
  const separate = await json(`/api/agents/${agentId}/chat-conversation`, { content: "Single file" });
  const file = await chat({ mode: "agent", conversationId: separate.id, content: "Single file" });
  assert.equal(file.message.artifacts[0].name, "sample.py");
  assert.equal((await request(`/api/conversations/${separate.id}/project`)).status, 404);
  const invalidFile = await chat({ mode: "agent", conversationId: separate.id, content: "Invalid file" });
  assert.equal(invalidFile.message.artifacts, undefined);
  assert.equal(invalidFile.message.toolEvents[0].status, "failed");
  const legacy = await chat({ conversationId: separate.id, content: "Legacy question" });
  assert.equal(legacy.message.mode, null);
  assert.equal(legacy.message.content, "Jawaban umum");
  await sql`UPDATE agents SET model_config=${sql.json({ provider: "openai", model: "gpt-4.1" })} WHERE id=${agentId}`;
  assert.deepEqual((await json(`/api/agents/${agentId}/chat-options`)).reasoningEfforts, ["auto"]);
  assert.equal((await request("/api/chat", { agentId, mode: "plan", content: "Unsupported", reasoningEffort: "medium" })).status, 400);
  if (process.env.ARTIFACT_SMOKE_BROWSER) {
    if (memoryRepository) {
      const { DaytonaWorkspace } = await import("./coding/adapters/daytona");
      const { MemoryWorkspace } = await import("./coding/adapters/memory");
      DaytonaWorkspace.create = async () => new MemoryWorkspace(randomUUID(), { README: "Fixture repository" }) as unknown as Awaited<ReturnType<typeof DaytonaWorkspace.create>>;
      const [approvalAgent] = await sql`INSERT INTO agents(organization_id,owner_user_id,name,model_config)
        VALUES(${org},${user},'Browser approval',${sql.json({ provider: "openai", model: "gpt-5-mini", codingTools: true })}) RETURNING id`;
      await sql`INSERT INTO llm_credentials(organization_id,agent_id,provider,encrypted_key)
        VALUES(${org},${approvalAgent!.id},'openai',${encryptSecret('fixture-only')})`;
    }
    await sql`UPDATE agents SET model_config=${sql.json({ provider: "openai", model: "gpt-5-mini" })} WHERE id=${agentId}`;
    const { smokeArtifactBrowser } = await import("./smoke-artifacts-browser");
    if (liveModel) {
      const [modelAgent] = await sql<{ id: string }[]>`INSERT INTO agents(organization_id,owner_user_id,name,model_config)
        VALUES(${org},${user},'Live model smoke',${sql.json({ ...liveModel.model_config, codingTools: false })}) RETURNING id`;
      await sql`INSERT INTO llm_credentials(organization_id,agent_id,provider,encrypted_key)
        VALUES(${org},${modelAgent!.id},'custom',${liveModel.encrypted_key})`;
    }
    if (daytonaKey && !memoryRepository) process.env.DAYTONA_API_KEY = daytonaKey;
    try {
      const browserChatResponses: { status: number; runStatus?: string }[] = [];
      await smokeArtifactBrowser(process.env.ARTIFACT_SMOKE_BROWSER, async (request) => {
        if (memoryRepository && new URL(request.url).pathname === "/api/chat" && request.method === "POST") {
          const input = await request.clone().json() as { content?: string };
          if (input.content === "Repository first") process.env.DAYTONA_API_KEY = "memory-fixture-only";
        }
        const response = await endpoint.fetch(request);
        if (new URL(request.url).pathname === "/api/chat" && request.method === "POST") {
          const body = await response.clone().json().catch(() => ({})) as { status?: string };
          browserChatResponses.push({ status: response.status, runStatus: body.status });
        }
        return response;
      }, org, (id) => { baseRevisionId = id; }, Boolean(liveModel), Boolean(daytonaKey) && !memoryRepository,
      memoryRepository ? async () => {
        // Advance only this temporary fixture's review deadline. The normal GET
        // route must perform expiry; the fixture does not set status or run state.
        const rows = await sql`UPDATE shell_approvals s SET expires_at=clock_timestamp()-interval '1 second'
          FROM agents a WHERE a.id=s.agent_id AND a.name='Browser approval'
          AND s.organization_id=${org} AND s.user_id=${user} AND s.status='pending' RETURNING s.id`;
        assert.equal(rows.length, 1, "Exactly one pending fixture review must be aged");
      } : undefined);
      if (agentRuntimeConfig.runtime === "openai-agents") {
        assert.ok(browserChatResponses.some((response) => response.status === 200 && response.runStatus === "cancelled"),
          "Outstanding chat request must return structured user cancellation");
        assert.ok(browserChatResponses.every((response) => response.status < 500), "Browser chat must not return HTTP 500");
        const stopped = await sql`SELECT r.status FROM coding_runs r JOIN messages m ON m.id=r.prompt_message_id
          WHERE r.organization_id=${org} AND r.user_id=${user} AND m.content='Browser stop'`;
        assert.equal(stopped.length, 1);
        assert.equal(stopped[0]!.status, "cancelled", "Browser Stop must persist cancellation");
        const reconnected = await sql`SELECT r.status,r.assistant_message_id FROM coding_runs r
          JOIN messages m ON m.id=r.prompt_message_id
          WHERE r.organization_id=${org} AND r.user_id=${user} AND m.content='Browser reconnect'`;
        assert.equal(reconnected.length, 1, "Reconnect must reuse the original run");
        assert.equal(reconnected[0]!.status, "completed");
        assert.ok(reconnected[0]!.assistant_message_id);
      }
      if (liveModel) {
        const [streamed] = await sql`SELECT 1 FROM coding_run_events e JOIN coding_runs r ON r.id=e.run_id
          JOIN agents a ON a.id=r.agent_id WHERE a.organization_id=${org} AND a.name='Live model smoke' AND e.kind='answer.delta' LIMIT 1`;
        assert.ok(streamed, "The configured provider emitted no visible text deltas");
      }
      if (memoryRepository) {
        const rejected = await sql`SELECT s.status,s.executed_at,s.execution_uncertain FROM shell_approvals s
          JOIN agents a ON a.id=s.agent_id WHERE s.organization_id=${org} AND s.user_id=${user}
          AND a.name='Browser approval' AND s.status='rejected'`;
        assert.equal(rejected.length, 1, "Browser rejection must persist exactly one rejected approval");
        assert.equal(rejected[0]!.executed_at, null);
        assert.equal(rejected[0]!.execution_uncertain, false);
        const [artifact] = await sql`SELECT count(*)::int AS total FROM chat_artifacts
          WHERE organization_id=${org} AND user_id=${user} AND name='rejected.ts'`;
        assert.equal(artifact!.total, 0, "Rejected browser proposal must not publish an artifact");
        const expired = await sql`SELECT s.executed_at,s.execution_uncertain,r.status AS run_status,r.completion_reason
          FROM shell_approvals s JOIN agents a ON a.id=s.agent_id
          JOIN coding_runs r ON r.id=s.run_id AND r.organization_id=s.organization_id AND r.user_id=s.user_id
          WHERE s.organization_id=${org} AND s.user_id=${user} AND a.name='Browser approval' AND s.status='expired'`;
        assert.equal(expired.length, 1);
        assert.equal(expired[0]!.executed_at, null);
        assert.equal(expired[0]!.execution_uncertain, false);
        assert.equal(expired[0]!.run_status, "cancelled");
        assert.equal(expired[0]!.completion_reason, "approval_expired");
        const [expiredArtifact] = await sql`SELECT count(*)::int AS total FROM chat_artifacts
          WHERE organization_id=${org} AND user_id=${user} AND name='expired.ts'`;
        assert.equal(expiredArtifact!.total, 0);
      }
    } finally {
      if (daytonaKey && !memoryRepository) {
        const previews = await sql<{ workspace_id: string }[]>`SELECT workspace_id FROM coding_projects
          WHERE organization_id=${org} AND user_id=${user} AND workspace_id IS NOT NULL`;
        const { createDaytonaClient } = await import("./coding/daytona-sandbox");
        const client = createDaytonaClient();
        for (const preview of previews) await (await client.get(preview.workspace_id)).delete(30);
      }
    }
  }
  if (daytonaKey) {
    resumedRepoTurns = 0;
    process.env.DAYTONA_API_KEY = daytonaKey;
    if (memoryRepository) {
      const { DaytonaWorkspace } = await import("./coding/adapters/daytona");
      const { MemoryWorkspace } = await import("./coding/adapters/memory");
      // Only this disposable process substitutes cloud creation; all approval,
      // ledger, HTTP and artifact publication code remains the application path.
      DaytonaWorkspace.create = async () => new MemoryWorkspace(randomUUID(), { "README": "Fixture repository" }) as unknown as Awaited<ReturnType<typeof DaytonaWorkspace.create>>;
    }
    const { getCodingRuntime } = await import("./coding/runtime");
    const changeModel = (model: string) => sql`
      UPDATE agents SET model_config=${sql.json({ provider: "openai", model, codingTools: true })} WHERE id=${agentId}`;
    await changeModel("gpt-5-mini");
    const repository = await json(`/api/agents/${agentId}/chat-conversation`, { content: "Repository smoke" });
    const repoScope = { orgId: org, userId: user, agentId, conversationId: repository.id };
    const repoMessages = async () => (await json(`/api/conversations/${repository.id}/messages`)).messages as any[];
    const repoArtifacts = async () => {
      const links = (await repoMessages()).flatMap((message) => message.artifacts ?? []);
      // The approval audit message and final SDK response can link the same
      // immutable revision. Count revisions, preserving separate versions.
      assert.ok(links.every((link) => link.revisionId));
      return [...new Map(links.map((link) => [link.revisionId, link])).values()];
    };
    const propose = async (content: string) => {
      const result = await chat({ mode: "agent", content, conversationId: repository.id, reasoningEffort: "high" });
      const { approvals } = await json(`/api/conversations/${repository.id}/shell-approvals`);
      const proposal = approvals.find((approval: any) => approval.runId === result.codingRunId);
      const run = await json(`/api/coding-runs/${result.codingRunId}/events`);
      assert.equal(run.status, "waiting", JSON.stringify(run.events));
      assert.ok(proposal?.baseVersion);
      return proposal;
    };
    const decide = async (proposal: any, decision: "approved" | "rejected") =>
      (await json(`/api/shell-approvals/${proposal.id}/decide`, { decision, baseVersion: proposal.baseVersion })).approval;
    try {
      const proposed = await propose("Repository first");
      assert.deepEqual(await repoArtifacts(), []);
      await changeModel("gpt-4.1");
      assert.equal((await decide(proposed, "approved")).status, "executed");
      const firstArtifacts = await repoArtifacts();
      assert.deepEqual(firstArtifacts.map((artifact) => artifact.name).sort(), ["fixture.ts", "remove.txt"], "First approval artifact links");
      const firstRevision = firstArtifacts.find((artifact) => artifact.name === "fixture.ts");
      assert.equal(resumedRepoTurns, 1, "First approval resume count");
      await changeModel("gpt-5-mini");
      const proposedSecond = await propose("Repository second");
      assert.equal((await decide(proposedSecond, "approved")).status, "executed");
      const fixtureRevisions = (await repoArtifacts()).filter((artifact) => artifact.name === "fixture.ts");
      assert.deepEqual(fixtureRevisions.map((artifact) => artifact.version), [1, 2]);
      assert.ok(fixtureRevisions.every((artifact) => artifact.artifactId === firstRevision.artifactId));
      const { artifact } = await json(`/api/artifacts/revisions/${firstRevision.revisionId}`);
      assert.match(artifact.content, /fixture = 1/);
      const [removed] = await sql`SELECT changes FROM coding_file_changes WHERE approval_id=${proposedSecond.id} AND stage='applied'`;
      assert.ok((removed?.changes as any[])?.some((change) => change.path === "remove.txt" && change.action === "Hapus"));
      const rejected = await propose("Repository reject");
      assert.equal((await decide(rejected, "rejected")).status, "rejected");
      assert.ok(!(await repoArtifacts()).some((artifact) => artifact.name === "rejected.ts"));
      assert.equal(resumedRepoTurns, 2);
      const read = await chat({ mode: "plan", conversationId: repository.id, content: "Repository read" });
      assert.equal(read.message.content, "File read in Plan");
      console.log(`${memoryRepository ? "Memory" : "Daytona"} repository approval smoke passed`);
    } finally {
      await getCodingRuntime().releaseConversation(repoScope);
    }
  }
  console.log("Artifact HTTP smoke passed");
} finally {
  await close?.();
  await root`DROP DATABASE ${root(name)} WITH (FORCE)`;
  await root.end();
}
process.exit(0);
