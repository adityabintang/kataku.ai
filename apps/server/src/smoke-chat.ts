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
  const { encryptSecret, sha256 } = await import("./crypto");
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
    if (String(input).startsWith("https://duckduckgo.com/html/")) {
      return new Response('<a class="result__a" href="https://docs.example/guide">Panduan resmi</a><a class="result__snippet">Ringkas.</a>');
    }
    return originalFetch(input, init);
  }) as typeof fetch;

  const call = (name: string, args: Record<string, unknown>) => ({ id: randomUUID(), name, arguments: args });
  let lastSeen: string[] = [];
  let answers = 0;
  let clarificationCalls = 0;
  registry.register("openai", {
    chat: async (messages, tools, _key, _model, _url, options) => {
      const system = messages[0]!.content;
      const userText = messages.filter((message) => message.role === "user").at(-1)!.content;
      const last = messages.at(-1)!;
      if (system.includes("agent spesialis")) {
        if (last.role === "tool") return { content: "Temuan peneliti", toolCalls: [] };
        return { content: "", toolCalls: [call("web_search", { query: "panduan" })] };
      }
      lastSeen = messages.filter((message) => message.role !== "system").map((message) => message.content);
      if ([
        "Klarifikasi langsung",
        "Klarifikasi persisten",
        "Klarifikasi UI",
        "Klarifikasi UI custom",
        "Lewati",
      ].includes(userText)) {
        clarificationCalls++;
        return {
          content: "",
          toolCalls: [call("ask_clarification", {
            question: "Platform apa yang digunakan?",
            options: [
              { label: "Web", description: "Buka lewat browser." },
              { label: "Mobile", description: "Pasang di ponsel." },
            ],
            allowCustom: true,
          })],
        };
      }
      if (userText === "Situs web untuk bisnis" || userText === "Web") {
        return { content: `Pilihan diterima: ${userText}.`, toolCalls: [] };
      }
      if (userText === "Rusak") throw new Error("Provider error 500: token=abcdef1234567890");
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
  const waitForRunStatus = async (runId: string, status: string) => {
    for (let attempt = 0; attempt < 200; attempt++) {
      const run = await json(`/api/coding-runs/${runId}`);
      if (run.status === status) return run;
      await Bun.sleep(50);
    }
    throw new Error(`Run ${runId} did not reach ${status}`);
  };
  const finished = async (runId: string) => {
    for (let attempt = 0; attempt < 200; attempt++) {
      const run = await json(`/api/coding-runs/${runId}`);
      if (["completed", "failed", "cancelled"].includes(run.status)) return run;
      await Bun.sleep(50);
    }
    throw new Error("Run did not finish");
  };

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

  // A direct run stores the structured question and resumes with a custom answer in the same run.
  const directConversation = await fresh("Klarifikasi langsung");
  await chat({ mode: "agent", conversationId: directConversation, content: "Klarifikasi langsung" });
  const directPending = await activity(directConversation);
  assert.equal(directPending.status, "waiting_input");
  assert.deepEqual(directPending.events.find((event: any) => event.type === "clarification").clarification, {
    question: "Platform apa yang digunakan?",
    options: [
      { label: "Web", description: "Buka lewat browser." },
      { label: "Mobile", description: "Pasang di ponsel." },
    ],
    allowCustom: true,
    status: "pending",
  });
  assert.equal(
    (await request(`/api/coding-runs/${directPending.id}/resume`, {})).status,
    400,
    "waiting_input cannot resume without an answer",
  );
  await json(`/api/coding-runs/${directPending.id}/resume`, { instruction: "Situs web untuk bisnis" });
  await finished(directPending.id);
  const directDone = await activity(directConversation);
  assert.equal(directDone.status, "completed");
  assert.equal(directDone.id, directPending.id);
  assert.equal(directDone.events.find((event: any) => event.type === "clarification").clarification.status, "answered");
  thread = await view(directConversation);
  assert.equal(thread.messages.filter((message: any) => message.role === "user" && message.content === "Situs web untuk bisnis").length, 1);
  assert.equal(lastSeen.at(-1), "Situs web untuk bisnis");
  assert.equal(lastSeen.filter((content) => content === "Situs web untuk bisnis").length, 1);

  // Skipping cancels the waiting run, and the provider does not receive another turn.
  const skippedConversation = await fresh("Lewati");
  await chat({ mode: "agent", conversationId: skippedConversation, content: "Lewati" });
  const skippedPending = await activity(skippedConversation);
  assert.equal(skippedPending.status, "waiting_input");
  const questionsBeforeSkip = clarificationCalls;
  await json(`/api/coding-runs/${skippedPending.id}/skip-clarification`, {});
  const skippedRun = await json(`/api/coding-runs/${skippedPending.id}`);
  assert.equal(skippedRun.status, "cancelled");
  const skippedEvents = await activity(skippedConversation);
  assert.equal(skippedEvents.events.find((event: any) => event.type === "clarification").clarification.status, "skipped");
  assert.equal(clarificationCalls, questionsBeforeSkip);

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
  // The persistent worker resumes the existing run after storing the selected answer.
  const persistentConversation = await fresh("Klarifikasi persisten");
  const persistentQueued = await chat({
    mode: "agent",
    conversationId: persistentConversation,
    content: "Klarifikasi persisten",
  });
  const persistentPending = await waitForRunStatus(persistentQueued.runId, "waiting_input");
  await json(`/api/coding-runs/${persistentPending.id}/resume`, { instruction: "Web" });
  await finished(persistentPending.id);
  const persistentDone = await activity(persistentConversation);
  assert.equal(persistentDone.id, persistentPending.id);
  assert.equal(persistentDone.status, "completed");
  assert.equal(persistentDone.events.find((event: any) => event.type === "clarification").clarification.status, "answered");
  thread = await view(persistentConversation);
  assert.equal(thread.messages.filter((message: any) => message.role === "user" && message.content === "Web").length, 1);

  const persistentSkipConversation = await fresh("Lewati");
  const persistentSkipQueued = await chat({
    mode: "agent",
    conversationId: persistentSkipConversation,
    content: "Lewati",
  });
  const persistentSkipPending = await waitForRunStatus(persistentSkipQueued.runId, "waiting_input");
  const persistentQuestionsBeforeSkip = clarificationCalls;
  await json(`/api/coding-runs/${persistentSkipPending.id}/skip-clarification`, {});
  const persistentSkipped = await finished(persistentSkipPending.id);
  assert.equal(persistentSkipped.status, "cancelled");
  const persistentSkipEvents = await activity(persistentSkipConversation);
  assert.equal(persistentSkipEvents.events.find((event: any) => event.type === "clarification").clarification.status, "skipped");
  assert.equal(clarificationCalls, persistentQuestionsBeforeSkip);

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

  // Optional: set CHAT_SMOKE_BROWSER to a Chromium path after building apps/web.
  if (process.env.CHAT_SMOKE_BROWSER) {
    const projectConversation = await fresh("Proyek resize");
    await chat({ mode: "plan", conversationId: projectConversation, content: "Proyek resize" });
    await sql`
      INSERT INTO coding_projects (conversation_id, organization_id, user_id, stack, files)
      VALUES (
        ${projectConversation},
        ${org!.id},
        ${user!.id},
        ${sql.json({ profile: "html", label: "HTML / CSS / JavaScript" })},
        ${sql.json({
          "index.html": "<!DOCTYPE html>\n<html lang=\"id\">\n<head><title>Contoh</title></head>\n<body><h1>Halo</h1></body>\n</html>\n",
          "README.md": "# Contoh",
          "src/script.js": "console.log(1)",
          "styles.css": "body { margin: 0; }",
        })}
      )`;
    for (const prompt of ["Klarifikasi UI", "Klarifikasi UI custom", "Lewati"]) {
      const conversationId = await fresh(prompt);
      const result = await chat({ mode: "agent", conversationId, content: prompt });
      const pending = await waitForRunStatus(result.runId, "waiting_input");
      assert.equal(pending.conversation_id, conversationId);
    }

    const { smokeClarificationBrowser } = await import("./smoke-clarification-browser");
    await smokeClarificationBrowser(
      process.env.CHAT_SMOKE_BROWSER,
      (request) => endpoint.fetch(request),
      org!.id as string,
    );
  }

  console.log("Chat HTTP smoke passed");
} finally {
  globalThis.fetch = originalFetch;
  await close?.();
  await root`DROP DATABASE ${root(name)} WITH (FORCE)`;
  await root.end();
}
process.exit(0);
