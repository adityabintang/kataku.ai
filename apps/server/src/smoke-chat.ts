/**
 * HTTP smoke test for message versions, checkpoints, tenant isolation and chat activity data.
 * Uses a throwaway local database and a scripted model, so it needs no API key.
 */
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import postgres from "postgres";

const baseUrl = new URL(process.env.DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/kataku");
assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(baseUrl.hostname), "Run against a local Postgres only");
const name = `chat_smoke_${randomUUID().replaceAll("-", "")}`;
const root = postgres(baseUrl.href, { max: 1, onnotice: () => {} });
await root`CREATE DATABASE ${root(name)}`;
let close: (() => Promise<void>) | undefined;
const originalFetch = globalThis.fetch;
try {
  baseUrl.pathname = `/${name}`;
  process.env.DATABASE_URL = baseUrl.href;
  process.env.ENCRYPTION_KEY = randomBytes(32).toString("base64");
  process.env.DAYTONA_API_KEY = "";
  process.env.TAVILY_API_KEY = "fixture";

  // Old data first, to prove the versioning migration linearizes it exactly once.
  const migration = postgres(baseUrl.href, { max: 1, onnotice: () => {} });
  const files = (await readdir("migrations")).filter((file) => file.endsWith(".sql")).sort();
  const apply = async (file: string) => migration.unsafe(await readFile(`migrations/${file}`, "utf8"));
  for (const file of files.filter((file) => file < "017")) await apply(file);
  const [oldUser] = await migration`INSERT INTO users(email) VALUES('old@example.test') RETURNING id`;
  const [oldOrg] = await migration`INSERT INTO organizations(name) VALUES('Old') RETURNING id`;
  const [oldAgent] = await migration`INSERT INTO agents(organization_id,owner_user_id,name) VALUES(${oldOrg!.id},${oldUser!.id},'Old') RETURNING id`;
  const [oldConversation] = await migration`INSERT INTO conversations(organization_id,agent_id,user_id) VALUES(${oldOrg!.id},${oldAgent!.id},${oldUser!.id}) RETURNING id`;
  for (const [index, content] of ["satu", "dua", "tiga"].entries()) {
    await migration`INSERT INTO messages(conversation_id,role,content,created_at)
      VALUES(${oldConversation!.id},${index === 1 ? "assistant" : "user"},${content},now() - ${3 - index} * interval '1 minute')`;
  }
  for (const file of files.filter((file) => file >= "017")) await apply(file);
  for (const file of files) await apply(file); // db:migrate re-runs every file
  const chain = await migration`SELECT id, parent_id, content FROM messages WHERE conversation_id=${oldConversation!.id} ORDER BY created_at`;
  assert.deepEqual(chain.map((row) => row.parent_id), [null, chain[0]!.id, chain[1]!.id]);
  const [migrated] = await migration`SELECT active_leaf_id FROM conversations WHERE id=${oldConversation!.id}`;
  assert.equal(migrated!.active_leaf_id, chain[2]!.id);
  await migration.end();

  const { sql } = await import("./db");
  close = () => sql.end();
  const { decryptSecret, encryptSecret, sha256 } = await import("./crypto");
  const { registry } = await import("./llm");
  const { agentRuntimeConfig } = await import("./agent-runtime/config");
  agentRuntimeConfig.enabled = false;
  const endpoint = (await import("./index")).default;

  const [user] = await sql`INSERT INTO users(email) VALUES('owner@example.test') RETURNING id`;
  const [other] = await sql`INSERT INTO users(email) VALUES('member@example.test') RETURNING id`;
  const [org] = await sql`INSERT INTO organizations(name) VALUES('Main') RETURNING id`;
  const [elsewhere] = await sql`INSERT INTO organizations(name) VALUES('Elsewhere') RETURNING id`;
  await sql`INSERT INTO organization_members(user_id,organization_id,role)
    VALUES(${user!.id},${org!.id},'owner'),(${other!.id},${org!.id},'member'),(${user!.id},${elsewhere!.id},'owner')`;
  await sql`INSERT INTO sessions(user_id,token_hash,expires_at)
    VALUES(${user!.id},${sha256("owner")},now()+interval '1 hour'),(${other!.id},${sha256("member")},now()+interval '1 hour')`;
  const config = { provider: "openai", model: "gpt-4o-mini" };
  const [agent] = await sql`INSERT INTO agents(organization_id,owner_user_id,name,model_config)
    VALUES(${org!.id},${user!.id},'Utama',${sql.json(config)}) RETURNING id`;
  const [helper] = await sql`INSERT INTO agents(organization_id,owner_user_id,name,model_config)
    VALUES(${org!.id},${user!.id},'Peneliti',${sql.json(config)}) RETURNING id`;
  for (const id of [agent!.id, helper!.id]) {
    await sql`INSERT INTO llm_credentials(organization_id,agent_id,provider,encrypted_key)
      VALUES(${org!.id},${id},'openai',${encryptSecret("fixture")})`;
  }

  globalThis.fetch = (async (input: any, init?: any) => {
    if (String(input) === "https://api.tavily.com/search") {
      return Response.json({ results: [{ title: "Panduan resmi", url: "https://docs.example/guide", content: "Ringkas." }] });
    }
    return originalFetch(input, init);
  }) as typeof fetch;

  const call = (name: string, args: Record<string, unknown>) => ({ id: randomUUID(), name, arguments: args });
  let lastSeen: string[] = [];
  let answers = 0;
  let transientAttempts = 0;
  let forbiddenAttempts = 0;
  let durableModelRequests = 0;
  registry.register("openai", {
    chat: async (messages, tools, _key, _model, _url, options) => {
      const system = messages[0]!.content;
      const userText = messages.filter((message) => message.role === "user").at(-1)!.content;
      const last = messages.at(-1)!;
      if (userText.startsWith("Approval publication HTTP")) {
        const results = messages.filter(message => message.role === "tool");
        if (!results.length) return {content:"",toolCalls:[call("workspace_create",{})]};
        if (results.length === 1) return {content:"",toolCalls:[call("command_run",{command:"npm install"})]};
        assert.equal(JSON.parse(last.content).ok,true,"The model must wait for definitive approval publication");
        return {content:"Approval HTTP recovery complete.",toolCalls:[]};
      }
      if (["Ledger crash fixture", "Receipt crash fixture", "Checkpoint crash fixture"].includes(userText)) {
        durableModelRequests++;
        if (last.role === "tool") return { content: "Durable artifact complete.", toolCalls: [], usage: { inputTokens: 50, outputTokens: 5, totalTokens: 55, source: "provider" as const } };
        return { content: "", toolCalls: [call("save_output_file", { name: userText === "Checkpoint crash fixture" ? "checkpoint-fixture.txt" : userText === "Receipt crash fixture" ? "receipt-fixture.txt" : "durable-fixture.txt", content: "Fixture artifact saved once." })], usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120, source: "provider" as const } };
      }
      if (userText === "Transient fixture") {
        transientAttempts++;
        if (transientAttempts === 1) throw new Error("Provider error 503: temporary fixture failure");
        return { content: "Recovered fixture.", toolCalls: [] };
      }
      if (userText === "Forbidden fixture") {
        forbiddenAttempts++;
        if (forbiddenAttempts === 2) return { content: "Retry completed.", toolCalls: [] };
        throw new Error("Provider error 403: forbidden fixture credential");
      }
      if (system.includes("agent spesialis")) {
        if (last.role === "tool") return { content: "Temuan peneliti", toolCalls: [] };
        return { content: "", toolCalls: [call("web_search", { query: "panduan" })] };
      }
      lastSeen = messages.filter((message) => message.role !== "system").map((message) => message.content);
      if (userText === "Rusak") throw new Error("Provider error 403: token=abcdef1234567890");
      if (userText === "Shell") {
        if (last.role === "tool") return { content: "Menunggu persetujuan.", toolCalls: [] };
        return { content: "", toolCalls: [call("run_shell_command", { command: "pwd" })] };
      }
      if (userText === "Kerjakan") {
        const done = messages.filter((message) => message.role === "tool").length;
        const todos = (status: string) => [{ content: "Cari sumber", status }];
        const script = [
          [call("update_plan", { title: "Riset", steps: [{ title: "Cari", status: "in_progress" }] }), call("update_todos", { todos: todos("in_progress") })],
          [call("web_search", { query: "panduan", apiKey: "jangan-disimpan" }), call("delegate_to_agent", { agent: "Peneliti", task: "Periksa panduan" })],
          [call("update_todos", { todos: todos("completed") })],
        ];
        const step = done === 0 ? 0 : done === 2 ? 1 : done === 4 ? 2 : -1;
        if (step >= 0) {
          await options?.onReasoning?.("Saya pikirkan dulu.");
          return { content: "", reasoning: "Saya pikirkan dulu.", toolCalls: script[step]!, usage: { inputTokens: 1000, outputTokens: 50, source: "provider" as const } };
        }
        assert.ok(tools.some((tool) => tool.name === "update_plan"));
      }
      answers++;
      return { content: `Jawaban ${answers}`, toolCalls: [] };
    },
  });

  const request = (path: string, data?: object, token = "owner", organization = org!.id as string) =>
    endpoint.fetch(new Request(`http://local${path}`, {
      method: data ? "POST" : "GET",
      headers: { Authorization: `Bearer ${token}`, "X-Organization-Id": organization, "Content-Type": "application/json" },
      body: data ? JSON.stringify(data) : undefined,
    }));
  const json = async (path: string, data?: object) => {
    const response = await request(path, data);
    const body = await response.json() as any;
    assert.ok(response.ok, `${path} ${response.status} ${JSON.stringify(body)}`);
    return body;
  };
  const chat = (data: object) => json("/api/chat", { agentId: agent!.id, mode: "plan", ...data });
  const view = (id: string) => json(`/api/conversations/${id}/messages`);
  const texts = (messages: any[]) => messages.map((message) => message.content);
  const fresh = async (title: string) =>
    (await json(`/api/agents/${agent!.id}/chat-conversation`, { content: title })).id as string;

  // Retry keeps the old answer and only the active version reaches the model.
  const first = await chat({ content: "Pertama" });
  const id = first.conversation.id as string;
  await chat({ conversationId: id, content: "Kedua" });
  let thread = await view(id);
  assert.deepEqual(texts(thread.messages), ["Pertama", "Jawaban 1", "Kedua", "Jawaban 2"]);
  const originalAnswer = thread.messages[1].id;
  await chat({ conversationId: id, content: "/retry", retry: true, retryMessageId: originalAnswer });
  thread = await view(id);
  assert.deepEqual(texts(thread.messages), ["Pertama", "Jawaban 3"]);
  assert.deepEqual(lastSeen, ["Pertama"]);
  assert.equal(thread.messages[1].versions.ids.length, 2);
  assert.equal(thread.messages[1].versions.index, 1);
  const runsAfterRetry = (await json(`/api/conversations/${id}/coding-runs`)).runs;
  assert.deepEqual(runsAfterRetry.map((run: any) => run.assistantMessageId), [thread.messages[1].id]);

  // Switching back restores the old continuation.
  thread = await json(`/api/conversations/${id}/branch`, { messageId: originalAnswer });
  assert.deepEqual(texts(thread.messages), ["Pertama", "Jawaban 1", "Kedua", "Jawaban 2"]);

  // Editing a prompt creates a sibling prompt.
  await chat({ conversationId: id, content: "Kedua diubah", editMessageId: thread.messages[2].id });
  thread = await view(id);
  assert.deepEqual(texts(thread.messages), ["Pertama", "Jawaban 1", "Kedua diubah", "Jawaban 4"]);
  assert.equal(thread.messages[2].versions.ids.length, 2);
  assert.deepEqual(lastSeen, ["Pertama", "Jawaban 1", "Kedua diubah"]);

  // Restoring a checkpoint rewinds the conversation without deleting anything.
  const before = (await sql`SELECT count(*)::int AS n FROM messages WHERE conversation_id=${id}`)[0]!.n;
  thread = await json(`/api/conversations/${id}/restore`, { messageId: originalAnswer });
  assert.deepEqual(texts(thread.messages), ["Pertama", "Jawaban 1"]);
  assert.equal(thread.continuation.count, 2);
  assert.equal((await sql`SELECT count(*)::int AS n FROM messages WHERE conversation_id=${id}`)[0]!.n, before);
  await chat({ conversationId: id, content: "Setelah dipulihkan" });
  assert.deepEqual(lastSeen, ["Pertama", "Jawaban 1", "Setelah dipulihkan"]);
  thread = await view(id);
  assert.equal(thread.messages[2].versions.ids.length, 3);
  assert.equal(thread.continuation, null);
  assert.equal((await request(`/api/conversations/${id}/restore`, { messageId: thread.messages[0].id })).status, 404);

  // Editing the first prompt starts a second root.
  await chat({ conversationId: id, content: "Pertama diubah", editMessageId: thread.messages[0].id });
  thread = await view(id);
  assert.equal(thread.messages.length, 2);
  assert.equal(thread.messages[0].versions.ids.length, 2);

  // Another user or organization cannot see or move these versions.
  for (const [token, organization] of [["member", org!.id], ["owner", elsewhere!.id]] as const) {
    assert.equal((await request(`/api/conversations/${id}/branch`, { messageId: originalAnswer }, token, organization)).status, 404);
    assert.equal((await request(`/api/conversations/${id}/restore`, { messageId: originalAnswer }, token, organization)).status, 404);
  }
  assert.equal((await request(`/api/conversations/${id}/messages`, undefined, "member")).status, 404);
  const separate = await json(`/api/agents/${agent!.id}/chat-conversation`, { content: "Percakapan lain" });
  await chat({ conversationId: separate.id, content: "Percakapan lain" });
  const foreign = await view(separate.id);
  assert.equal((await request(`/api/conversations/${id}/branch`, { messageId: foreign.messages[0].id })).status, 404);

  // Activity data: reasoning, arguments, sources, plan, to-dos, subagent and context usage.
  const work = await chat({ mode: "agent", conversationId: await fresh("Kerja"), content: "Kerjakan" });
  const activity = async (conversationId: string) => (await json(`/api/conversations/${conversationId}/coding-runs`)).runs.at(-1);
  const checkActivity = (run: any) => {
    const events = run.events as any[];
    assert.equal(run.status, "completed", JSON.stringify(run));
    assert.ok(events.some((event) => event.type === "reasoning" && event.text === "Saya pikirkan dulu."));
    const search = events.find((event) => event.type === "tool_finished" && event.toolName === "web_search");
    assert.deepEqual(search.sources, [{ url: "https://docs.example/guide", title: "Panduan resmi" }]);
    const started = events.find((event) => event.type === "tool_started" && event.toolName === "web_search");
    assert.equal(started.args.query, "panduan");
    assert.equal(started.task, "Cari sumber");
    assert.ok(!JSON.stringify(events).includes("jangan-disimpan"));
    assert.equal(events.filter((event) => event.type === "plan").length, 1);
    assert.equal(events.find((event) => event.type === "queue").todos[0].status, "completed");
    const sub = events.find((event) => event.type === "subagent").subagent;
    assert.equal(sub.name, "Peneliti");
    assert.equal(sub.status, "done");
    assert.equal(sub.steps[0].toolName, "web_search");
    assert.equal(sub.result, "Temuan peneliti");
    assert.equal(sub.sources.length, 1);
    const usage = events.filter((event) => event.type === "usage");
    assert.equal(usage.length, 1);
    assert.equal(usage[0].usage.contextWindow, 128000);
    assert.equal(usage[0].usage.estimated, true);
  };
  checkActivity(await activity(work.conversation.id));
  const [live] = await sql`SELECT count(*)::int AS n FROM coding_run_events
    WHERE conversation_id=${work.conversation.id} AND kind IN ('activity','reasoning.delta')`;
  assert.ok(live!.n > 0);

  // A failed run keeps a redacted error and stack.
  const failed = await chat({ mode: "agent", conversationId: await fresh("Rusak"), content: "Rusak" });
  const failedRun = await activity(failed.conversation.id);
  assert.equal(failedRun.status, "failed");
  assert.ok(failedRun.events.find((event: any) => event.type === "failed").stack);
  assert.ok(!JSON.stringify(failedRun).includes("abcdef1234567890"));

  // A pending approval blocks version changes until it is decided.
  const shell = await chat({ mode: "plan", conversationId: await fresh("Perintah"), content: "Perintah awal" });
  await chat({ mode: "agent", conversationId: shell.conversation.id, content: "Shell" });
  thread = await view(shell.conversation.id);
  const blocked = await request(`/api/conversations/${shell.conversation.id}/restore`, { messageId: thread.messages[1].id });
  assert.equal(blocked.status, 409);
  assert.equal((await request("/api/chat", { agentId: agent!.id, mode: "agent", conversationId: shell.conversation.id, content: "/retry" })).status, 409);
  const { approvals } = await json(`/api/conversations/${shell.conversation.id}/shell-approvals`);
  assert.equal(approvals.length, 1);
  await json(`/api/shell-approvals/${approvals[0].id}/decide`, { decision: "rejected" });
  await json(`/api/conversations/${shell.conversation.id}/restore`, { messageId: thread.messages[1].id });
  assert.equal((await json(`/api/conversations/${shell.conversation.id}/shell-approvals`)).approvals.length, 0);

  // The persistent worker records the same data and supports retry as a version.
  agentRuntimeConfig.enabled = true;
  agentRuntimeConfig.workerPollMs = 50;
  const { worker } = await import("./agent-runtime/main");
  close = async () => { worker.stop(); await Bun.sleep(300); await sql.end(); };
  const finished = async (runId: string) => {
    for (let attempt = 0; attempt < 200; attempt++) {
      const run = await json(`/api/coding-runs/${runId}`);
      if (["completed", "failed", "cancelled", "paused"].includes(run.status)) return run;
      await Bun.sleep(50);
    }
    throw new Error("Run did not finish");
  };
  const upload = await json("/api/artifacts", { name: "catatan.md", content: "# Catatan" });
  const queued = await chat({ mode: "agent", content: "Kerjakan", references: [upload.artifact.revisionId] });
  assert.equal(queued.status, "queued");
  await finished(queued.runId);
  checkActivity(await activity(queued.conversationId));
  thread = await view(queued.conversationId);
  assert.equal(thread.messages[0].mode, "agent");
  assert.equal(thread.messages[0].references[0].revisionId, upload.artifact.revisionId);
  const again = await chat({ mode: "agent", conversationId: queued.conversationId, content: "/retry", retryMessageId: thread.messages[1].id });
  await finished(again.runId);
  thread = await view(queued.conversationId);
  assert.equal(thread.messages.length, 2);
  assert.equal(thread.messages[1].versions.ids.length, 2);
  assert.ok((await sql`SELECT count(*)::int AS n FROM messages WHERE conversation_id=${queued.conversationId} AND role='user'`)[0]!.n === 1);

  const transient = await chat({ mode: "agent", content: "Transient fixture" });
  assert.equal((await finished(transient.runId)).status, "completed");
  assert.equal(transientAttempts, 2);
  assert.ok((await sql`SELECT seq FROM coding_run_events WHERE run_id=${transient.runId} AND kind='run.retrying'`).length > 0);
  const forbidden = await chat({ mode: "agent", content: "Forbidden fixture" });
  assert.equal((await finished(forbidden.runId)).status, "failed");
  assert.equal(forbiddenAttempts, 1);
  assert.equal((await sql`SELECT seq FROM coding_run_events WHERE run_id=${forbidden.runId} AND kind='run.retrying'`).length, 0);
  const failedPrompt = (await view(forbidden.conversationId)).messages[0].id;
  const retried = await chat({
    mode: "agent", conversationId: forbidden.conversationId, content: "/retry", retryMessageId: failedPrompt,
  });
  assert.equal((await finished(retried.runId)).status, "completed");
  const timeline = await json(`/api/conversations/${forbidden.conversationId}/coding-runs`);
  assert.deepEqual(timeline.runs.map((run: any) => run.id), [retried.runId]);
  const previous = await json(`/api/coding-runs/${forbidden.runId}`);
  assert.equal(previous.status, "failed");
  assert.equal(previous.canResume, false);
  assert.equal((await request(`/api/coding-runs/${forbidden.runId}/resume`, {})).status, 409);
  if (agentRuntimeConfig.runtime === "openai-agents") {
    const { PostgresRunDecisionStore } = await import("./agent-runtime/postgres-decisions");
    const complete = PostgresRunDecisionStore.prototype.complete;
    let injected = false;
    PostgresRunDecisionStore.prototype.complete = async function (decision) {
      if (!injected && decision.result.toolCalls.some(call => call.name === "save_output_file" && call.arguments.name === "durable-fixture.txt")) {
        injected = true;
        throw new Error("Injected crash after ledger result and checkpoint, before decision completion");
      }
      return complete.call(this, decision);
    };
    try {
      const durable = await chat({ mode: "agent", content: "Ledger crash fixture" });
      assert.equal((await finished(durable.runId)).status, "failed");
      assert.equal(injected, true);
      assert.equal(durableModelRequests, 1);
      await json(`/api/coding-runs/${durable.runId}/resume`, {});
      const recovered = await finished(durable.runId);
      assert.equal(recovered.status, "completed");
      assert.equal(durableModelRequests, 2, "Saved decision replay must not request another tool decision");
      assert.equal(Number(recovered.input_tokens), 150);
      assert.equal(Number(recovered.output_tokens), 25);
      assert.equal(Number(recovered.total_tokens), 175, "Replayed decisions must not double count tokens");
      const artifacts = await sql`SELECT r.id FROM chat_artifacts a JOIN chat_artifact_revisions r ON r.artifact_id=a.id
        WHERE a.organization_id=${org!.id} AND a.user_id=${user!.id} AND a.name='durable-fixture.txt'`;
      assert.equal(artifacts.length, 1, "Completed artifact operation must not create a second revision");
      const viewAfterRecovery = await view(durable.conversationId);
      assert.ok(viewAfterRecovery.messages.at(-1).artifacts?.some((a: any) => a.revisionId === artifacts[0]!.id), "Restored artifact output must remain linked to the final response");
      assert.equal((await sql`SELECT id FROM agent_model_requests WHERE run_id=${durable.runId}`).length, 2);
    } finally { PostgresRunDecisionStore.prototype.complete = complete; }
    const execute = PostgresRunDecisionStore.prototype.execute;
    let receiptCrashInjected = false;
    PostgresRunDecisionStore.prototype.execute = async function (decision, position, call, invoke, capture) {
      return execute.call(this, decision, position, call, async () => {
        const output = await invoke();
        if (!receiptCrashInjected && call.name === "save_output_file" && call.arguments.name === "receipt-fixture.txt") {
          receiptCrashInjected = true;
          throw new Error("Injected crash after artifact receipt commit before ledger result");
        }
        return output;
      }, capture);
    };
    try {
      const before = durableModelRequests;
      const receiptRun = await chat({ mode: "agent", content: "Receipt crash fixture" });
      assert.equal((await finished(receiptRun.runId)).status, "paused");
      assert.equal(receiptCrashInjected, true);
      assert.equal(durableModelRequests, before + 1);
      assert.equal((await sql`SELECT id FROM agent_tool_executions WHERE run_id=${receiptRun.runId} AND status='uncertain'`).length, 1);
      assert.equal((await sql`SELECT id FROM agent_operation_receipts WHERE run_id=${receiptRun.runId} AND kind='artifact'`).length, 1);
      await json(`/api/coding-runs/${receiptRun.runId}/resume`, {});
      const recovered = await finished(receiptRun.runId);
      assert.equal(recovered.status, "completed");
      assert.equal(durableModelRequests, before + 2);
      assert.equal(Number(recovered.total_tokens), 175);
      const revisions = await sql`SELECT r.id FROM chat_artifacts a JOIN chat_artifact_revisions r ON r.artifact_id=a.id
        WHERE a.organization_id=${org!.id} AND a.user_id=${user!.id} AND a.name='receipt-fixture.txt'`;
      assert.equal(revisions.length, 1, "Receipt reconciliation must not repeat the artifact mutation");
      assert.ok((await view(receiptRun.conversationId)).messages.at(-1).artifacts?.some((a: any) => a.revisionId === revisions[0]!.id));
    } finally { PostgresRunDecisionStore.prototype.execute = execute; }
    let checkpointCrashInjected = false;
    PostgresRunDecisionStore.prototype.complete = async function (decision) {
      await complete.call(this, decision);
      if (!checkpointCrashInjected && decision.result.toolCalls.some(call => call.arguments.name === "checkpoint-fixture.txt")) {
        checkpointCrashInjected = true;
        throw new Error("Injected crash after checkpoint and decision completion before next model request");
      }
    };
    try {
      const before = durableModelRequests;
      const checkpointRun = await chat({ mode: "agent", content: "Checkpoint crash fixture" });
      assert.equal((await finished(checkpointRun.runId)).status, "failed");
      assert.equal(checkpointCrashInjected, true);
      assert.equal((await sql`SELECT id FROM agent_run_decisions WHERE run_id=${checkpointRun.runId} AND status='pending'`).length, 0);
      const [saved] = await sql`SELECT encrypted_state FROM agent_checkpoints WHERE run_id=${checkpointRun.runId} ORDER BY version DESC LIMIT 1`;
      assert.equal(JSON.parse(decryptSecret(saved!.encrypted_state)).outputRevisionIds.length, 1);
      await json(`/api/coding-runs/${checkpointRun.runId}/resume`, {});
      const recovered = await finished(checkpointRun.runId);
      assert.equal(recovered.status, "completed");
      assert.equal(durableModelRequests, before + 2);
      assert.equal(Number(recovered.total_tokens), 175);
      const revisions = await sql`SELECT r.id FROM chat_artifacts a JOIN chat_artifact_revisions r ON r.artifact_id=a.id
        WHERE a.organization_id=${org!.id} AND a.user_id=${user!.id} AND a.name='checkpoint-fixture.txt'`;
      assert.equal(revisions.length, 1);
      assert.ok((await view(checkpointRun.conversationId)).messages.at(-1).artifacts?.some((a: any) => a.revisionId === revisions[0]!.id), "A completed decision must retain its output through checkpoint-only recovery");
    } finally { PostgresRunDecisionStore.prototype.complete = complete; }
    // Exercise the actual API/approval service and both continuation paths, without Daytona calls.
    const { CodingToolRuntime } = await import("./coding/tools");
    const originalRun = CodingToolRuntime.prototype.run;
    const originalApproved = CodingToolRuntime.prototype.runApproved;
    const originalRestore = CodingToolRuntime.prototype.restoreWorkspace;
    let approvalDispatches = 0;
    CodingToolRuntime.prototype.run = async (name) => {
      if (name === "workspace_create") return JSON.stringify({ok:true,data:{id:"http-fixture-workspace"}});
      if (name === "command_run") return JSON.stringify({ok:false,error:{code:"approval_required",message:"Review fixture command."},data:{workspaceId:"http-fixture-workspace"}});
      throw new Error("Unexpected coding call in HTTP approval fixture");
    };
    CodingToolRuntime.prototype.runApproved = async () => {approvalDispatches++;return JSON.stringify({ok:true,stdout:"Fixture command completed.",exitCode:0});};
    CodingToolRuntime.prototype.restoreWorkspace = async (_ctx,id) => id === "http-fixture-workspace";
    process.env.DAYTONA_API_KEY="http-fixture-no-real-key";
    process.env.DAYTONA_API_URL="http://127.0.0.1:9";
    await sql`UPDATE agents SET model_config=${sql.json({...config,codingTools:true})} WHERE id=${agent!.id}`;
    try {
      for (const persistent of [false,true]) {
        agentRuntimeConfig.enabled=persistent;
        const proposed = await chat({mode:"agent",content:`Approval publication HTTP ${persistent ? "persistent" : "inline"}`});
        const conversationId=proposed.conversationId ?? proposed.conversation.id;
        const runId=proposed.runId ?? proposed.codingRunId;
        for(let i=0;i<200;i++) {
          if((await json(`/api/coding-runs/${runId}`)).status === "waiting" && (await sql`SELECT lease_owner FROM coding_runs WHERE id=${runId}`)[0]!.lease_owner === null)break;
          await Bun.sleep(50);
        }
        const {approvals}=await json(`/api/conversations/${conversationId}/shell-approvals`);
        assert.equal(approvals.length,1);
        const approval=approvals[0];
        await sql.unsafe(`CREATE FUNCTION fixture_http_publication_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
          IF NEW.content='Perintah selesai. Lihat hasilnya di terminal.' THEN RAISE EXCEPTION 'Injected HTTP publication failure'; END IF;
          RETURN NEW; END $$`);
        await sql.unsafe(`CREATE TRIGGER fixture_http_publication_failure BEFORE INSERT ON messages FOR EACH ROW EXECUTE FUNCTION fixture_http_publication_failure()`);
        const before=approvalDispatches;
        assert.equal((await request(`/api/shell-approvals/${approval.id}/decide`,{decision:"approved"})).status,500);
        assert.equal(approvalDispatches,before+1);
        assert.equal((await sql`SELECT finalized_at FROM coding_approval_results WHERE approval_id=${approval.id}`)[0]!.finalized_at,null);
        await sql`UPDATE coding_runs SET status='paused' WHERE id=${runId}`;
        assert.equal((await json(`/api/coding-runs/${runId}`)).canResume,false,"Unpublished approval results must not expose a generic resume action");
        assert.equal((await request(`/api/coding-runs/${runId}/resume`,{})).status,409);
        await sql`UPDATE coding_runs SET status='waiting' WHERE id=${runId}`;
        await sql.unsafe(`DROP TRIGGER fixture_http_publication_failure ON messages`);
        await sql.unsafe(`DROP FUNCTION fixture_http_publication_failure()`);
        await Promise.all([json(`/api/conversations/${conversationId}/shell-approvals`),json(`/api/conversations/${conversationId}/shell-approvals`)]);
        for(let i=0;i<200;i++) {
          const [state]=await sql`SELECT status,lease_owner FROM coding_runs WHERE id=${runId}`;
          if(state!.status === "completed" && state!.lease_owner === null)break;
          await Bun.sleep(50);
        }
        assert.equal((await json(`/api/coding-runs/${runId}`)).status,"completed");
        assert.equal((await view(conversationId)).messages.at(-1).content,"Approval HTTP recovery complete.");
        assert.equal(approvalDispatches,before+1,"Recovering a definitive result must not run the approved command twice");
        assert.equal((await request(`/api/shell-approvals/${approval.id}/decide`,{decision:"approved"})).status,409);
        assert.equal((await sql`SELECT seq FROM coding_run_events WHERE run_id=${runId} AND kind='command.exit'`).length,1);
        assert.equal((await sql`SELECT id FROM messages WHERE conversation_id=${conversationId} AND content='Perintah selesai. Lihat hasilnya di terminal.'`).length,1);
      }
    } finally {
      CodingToolRuntime.prototype.run=originalRun;
      CodingToolRuntime.prototype.runApproved=originalApproved;
      CodingToolRuntime.prototype.restoreWorkspace=originalRestore;
      process.env.DAYTONA_API_KEY="";
      await sql`UPDATE agents SET model_config=${sql.json(config)} WHERE id=${agent!.id}`;
    }
  }
  console.log("Chat HTTP smoke passed (including worker 503 retry and terminal 403)");
} finally {
  globalThis.fetch = originalFetch;
  await close?.();
  await root`DROP DATABASE ${root(name)} WITH (FORCE)`;
  await root.end();
}
process.exit(0);
