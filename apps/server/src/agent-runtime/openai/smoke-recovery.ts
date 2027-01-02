/** Real isolated PostgreSQL, scripted models, no application DB writes or real model calls. */
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readdir, readFile } from "node:fs/promises";
import postgres from "postgres";
import type { AgentCheckpointState } from "../types";

const url = new URL(
  process.env.DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/kataku",
);
assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(url.hostname), "Use local PostgreSQL only");
const database = `sdk_recovery_${randomUUID().replaceAll("-", "")}`;
const root = postgres(url.href, { max: 1, onnotice: () => {} });
await root`CREATE DATABASE ${root(database)}`;
let close: (() => Promise<void>) | undefined;
try {
  url.pathname = `/${database}`;
  process.env.DATABASE_URL = url.href;
  process.env.ENCRYPTION_KEY = randomBytes(32).toString("base64");
  // Keep project fixture storage local, independent of the application's R2 configuration.
  process.env.PROJECT_R2_BUCKET = "";
  process.env.PROJECT_R2_ENDPOINT = "";
  process.env.PROJECT_R2_ACCESS_KEY_ID = "";
  process.env.PROJECT_R2_SECRET_ACCESS_KEY = "";
  process.env.DAYTONA_API_KEY = "isolated-fixture-not-a-real-key";
  process.env.DAYTONA_API_URL = "http://127.0.0.1:9";
  const migration = postgres(url.href, { max: 1, onnotice: () => {} });
  for (const file of (await readdir("migrations")).filter((f) => f.endsWith(".sql")).sort()) {
    await migration.unsafe(await readFile(`migrations/${file}`, "utf8"));
  }
  await migration.unsafe(await readFile("migrations/018_agent_runtime.sql", "utf8"));
  await migration.unsafe(await readFile("migrations/019_agent_decisions.sql", "utf8"));
  await migration.end();
  const { sql } = await import("../../db");
  close = () => sql.end();
  const { agentRuntimeConfig, runtimeForOrganization } = await import("../config");
  const {
    enqueuePersistentRun,
    claimReadyRun,
    renewLease,
    saveCheckpoint,
    loadLatestCheckpoint,
    finishRun,
    resumeRun,
  } = await import("../queue");
  const { AgentRuntimeRegistry } = await import("../registry");
  const { postgresSessionStore } = await import("./postgres-session");
  const { toSdkMessages } = await import("./messages");
  const { scriptedProvider } = await import("../testing/scripted-provider");
  const [user] =
    await sql`INSERT INTO users(email) VALUES('sdk-recovery@example.test') RETURNING id`;
  const [org] =
    await sql`INSERT INTO organizations(name) VALUES('SDK recovery fixture') RETURNING id`;
  await sql`INSERT INTO organization_members(user_id,organization_id,role) VALUES(${user.id},${org.id},'owner')`;
  const [agent] =
    await sql`INSERT INTO agents(organization_id,owner_user_id,name) VALUES(${org.id},${user.id},'SDK fixture') RETURNING id`;
  const [conversation] =
    await sql`INSERT INTO conversations(organization_id,agent_id,user_id) VALUES(${org.id},${agent.id},${user.id}) RETURNING id`;
  const scope = {
    organizationId: org.id as string,
    userId: user.id as string,
    agentId: agent.id as string,
    conversationId: conversation.id as string,
  };
  const initial: AgentCheckpointState = {
    schemaVersion: 2,
    runtime: "openai-agents",
    objective: "Read once",
    messages: [{ role: "user", content: "Read once" }],
    model: { provider: "custom", id: "fixture" },
    round: 0,
    mode: "agent",
    documentBases: ["base-fixture"],
  };
  agentRuntimeConfig.runtime = "legacy";
  agentRuntimeConfig.pilotOrganizationIds.add(scope.organizationId);
  assert.equal(
    runtimeForOrganization(randomUUID()),
    "legacy",
    "Pilot must not affect another organization",
  );
  const queued = await enqueuePersistentRun({
    ...scope,
    requestId: randomUUID(),
    content: "Read once",
    source: "dashboard",
    initialState: initial,
  });
  agentRuntimeConfig.pilotOrganizationIds.delete(scope.organizationId);
  assert.equal(runtimeForOrganization(scope.organizationId), "legacy");
  const claims = await Promise.all([
    claimReadyRun("worker-one", 60_000),
    claimReadyRun("worker-two", 60_000),
  ]);
  assert.equal(claims.filter(Boolean).length, 1);
  const run = claims.find(Boolean)!;
  assert.equal(run.id, queued.runId);
  assert.equal(run.runtime, "openai-agents");
  const runtime = new AgentRuntimeRegistry().get(run.runtime);
  let effects = 0;
  const first = scriptedProvider([
    { content: "", toolCalls: [{ id: "read-once", name: "read", arguments: {} }] },
    { error: "Provider error 503: fixture restart boundary" },
  ]);
  const tools = [
    {
      name: "read",
      description: "Read fixture",
      parameters: { type: "object", properties: {}, additionalProperties: false },
    },
  ];
  const common = {
    tools,
    apiKey: "private-fixture",
    model: "fixture",
    mode: "agent" as const,
    maxRounds: 25,
    executionContext: { ...scope, runId: run.id },
  };
  const failed = await runtime.run({
    ...common,
    messages: initial.messages,
    provider: first.provider,
    sessionStore: postgresSessionStore(run, toSdkMessages(initial.messages)),
    runTool: async () => {
      effects++;
      return "Read result";
    },
    onRoundComplete: async (messages, round, metadata) => {
      assert.ok(await saveCheckpoint(run, { ...initial, ...metadata, messages, round }));
    },
  });
  assert.equal(failed.status, "failed");
  assert.equal(effects, 1);
  const partial = await loadLatestCheckpoint(run);
  assert.ok(partial);
  assert.equal(partial.runtime, "openai-agents");
  assert.equal(partial.documentBases?.[0], "base-fixture");
  assert.equal(partial.messages.filter((m) => m.role === "tool").length, 1);
  assert.ok(await finishRun({ run, status: "failed", reason: "fixture restart" }));
  assert.ok(await resumeRun({ ...scope, runId: run.id }));
  const restarted = await claimReadyRun("replacement-worker", 60_000);
  assert.ok(restarted);
  assert.equal(restarted.runtime, "openai-agents");
  assert.ok(restarted.leaseVersion > run.leaseVersion);
  const recovered = await loadLatestCheckpoint(restarted);
  assert.ok(recovered);
  const second = scriptedProvider([
    { content: "Recovered without repeating the tool.", toolCalls: [] },
  ]);
  const completed = await new AgentRuntimeRegistry().get(restarted.runtime).run({
    ...common,
    messages: recovered.messages,
    provider: second.provider,
    sessionStore: postgresSessionStore(restarted, toSdkMessages(recovered.messages)),
    runTool: async () => {
      effects++;
      throw new Error("Completed tool was dispatched again");
    },
  });
  assert.equal(completed.status, "completed");
  assert.equal(effects, 1);
  assert.equal(second.requests.length, 1);
  assert.equal(second.requests[0]!.messages.filter((m) => m.role === "user").length, 1);
  assert.equal(second.requests[0]!.messages.filter((m) => m.role === "tool").length, 1);
  const persisted = await loadLatestCheckpoint(restarted);
  assert.equal(persisted?.messages.filter((m) => m.role === "tool").length, 1);
  const stale = postgresSessionStore(run, []);
  await assert.rejects(stale.read(), /lease was lost/);
  assert.equal(await stale.compareAndSet(run.checkpointVersion, []), false);
  await assert.rejects(
    postgresSessionStore({ ...restarted, organizationId: randomUUID() }, []).read(),
    /lease was lost/,
  );
  await sql`UPDATE coding_runs SET lease_expires_at=now()-interval '1 second' WHERE id=${run.id}`;
  assert.equal(await saveCheckpoint(restarted, recovered), null);
  const takeover = await claimReadyRun("takeover-worker", 60_000);
  assert.ok(takeover);
  assert.equal(takeover.runtime, "openai-agents");
  assert.ok(await finishRun({ run: takeover, status: "completed", reason: "fixture complete" }));
  // New runs after rollback resolve legacy, while the earlier pilot run above
  // recovered and completed with its persisted SDK identity.
  const rollbackQueued = await enqueuePersistentRun({
    ...scope,
    requestId: randomUUID(),
    content: "Rollback new run",
    source: "dashboard",
    initialState: { ...initial, runtime: "legacy" },
  });
  const rollbackRun = await claimReadyRun("rollback-worker", 60_000);
  assert.ok(rollbackRun);
  assert.equal(rollbackRun.id, rollbackQueued.runId);
  assert.equal(rollbackRun.runtime, "legacy");
  assert.equal((await loadLatestCheckpoint(rollbackRun))?.runtime, "legacy");
  const rollbackProvider = scriptedProvider([
    { content: "Legacy rollback completed.", toolCalls: [] },
  ]);
  const rollbackResult = await new AgentRuntimeRegistry().get(rollbackRun.runtime).run({
    messages: initial.messages,
    tools: [],
    provider: rollbackProvider.provider,
    apiKey: "fixture-only",
    model: "fixture",
    maxRounds: 3,
    runTool: async () => {
      throw new Error("Rollback fixture must not dispatch tools");
    },
  });
  assert.equal(rollbackResult.status, "completed");
  assert.equal(rollbackResult.content, "Legacy rollback completed.");
  assert.equal(rollbackProvider.requests.length, 1);
  assert.ok(
    await finishRun({
      run: rollbackRun,
      status: "completed",
      reason: "rollback new run completed",
    }),
  );
  const { PostgresRunDecisionStore } = await import("../postgres-decisions");
  const { canonicalArguments, operationKey } = await import("../decisions");
  const { sha256, encryptSecret } = await import("../../crypto");
  const newRun = async (content: string) => {
    const queued = await enqueuePersistentRun({
      ...scope,
      runtime: "openai-agents",
      requestId: randomUUID(),
      content,
      source: "dashboard",
      initialState: { ...initial, objective: content },
    });
    const claimed = await claimReadyRun(`fixture-${content}`, 60_000);
    assert.ok(claimed);
    assert.equal(claimed.id, queued.runId);
    return claimed;
  };
  const stableRun = await newRun("stable identity");
  const store = new PostgresRunDecisionStore(stableRun);
  const stableCall = {
    id: "provider-id-one",
    name: "save_output_file",
    arguments: { name: "one.txt", content: "one" },
  };
  const saved = await store.save({ content: "", toolCalls: [stableCall] }, initial.messages);
  assert.equal((await new PostgresRunDecisionStore(stableRun).loadPending())?.id, saved.id);
  await assert.rejects(
    store.save({ content: "new decision forbidden", toolCalls: [] }, initial.messages),
    /stored model decision/,
  );
  let stableEffects = 0;
  const result = await store.execute(
    saved,
    0,
    stableCall,
    async () => {
      stableEffects++;
      return "saved once";
    },
    () => ({ outputRevisionIds: ["fixture-revision"] }),
  );
  assert.equal(result.replayed, false);
  const reused = await store.execute(
    saved,
    0,
    {
      ...stableCall,
      id: "provider-id-after-retry",
      arguments: { content: "one", name: "one.txt" },
    },
    async () => {
      stableEffects++;
      return "must not execute";
    },
  );
  assert.equal(reused.output, "saved once");
  assert.equal(reused.replayed, true);
  assert.deepEqual(reused.recoveryState?.outputRevisionIds, ["fixture-revision"]);
  assert.equal(stableEffects, 1);
  await assert.rejects(
    store.execute(saved, 0, { ...stableCall, name: "different_tool" }, async () => "unsafe"),
    /name or arguments/,
  );
  await assert.rejects(
    store.execute(
      saved,
      0,
      { ...stableCall, arguments: { ...stableCall.arguments, content: "different" } },
      async () => "unsafe",
    ),
    /name or arguments/,
  );
  await sql`UPDATE agent_tool_executions SET arguments_hash='tampered' WHERE run_id=${stableRun.id}`;
  await assert.rejects(
    store.execute(saved, 0, stableCall, async () => "unsafe"),
    /argument hash/,
  );
  await sql`UPDATE agent_tool_executions SET arguments_hash=${sha256(canonicalArguments(stableCall.arguments))} WHERE run_id=${stableRun.id}`;
  await store.complete(saved);
  const next = await store.save({ content: "", toolCalls: [stableCall] }, initial.messages);
  assert.equal(next.step, saved.step + 1);
  await store.execute(next, 0, stableCall, async () => {
    stableEffects++;
    return "new step";
  });
  await store.complete(next);
  assert.equal(
    stableEffects,
    2,
    "Same provider call ID in a genuinely new step must remain a new operation",
  );
  assert.notEqual(operationKey(stableRun.id, saved, 0), operationKey(stableRun.id, next, 0));
  await assert.rejects(
    new PostgresRunDecisionStore({ ...stableRun, organizationId: randomUUID() }).loadPending(),
    /ownership was lost/,
  );
  assert.ok(
    await finishRun({ run: stableRun, status: "completed", reason: "stable identity verified" }),
  );

  // An older provider batch selected both a standalone project and a workspace.
  // On restart the first effect is already committed and neither tool is enabled.
  const setupCalls = ["update_plan", "update_todos", "start_project", "workspace_create"].map(
    (name) => ({ name, id: randomUUID(), arguments: {} }),
  );
  const setupRun = await newRun("mixed setup recovery");
  const setupStore = new PostgresRunDecisionStore(setupRun);
  const setupDecision = await setupStore.save(
    { content: "", toolCalls: setupCalls },
    initial.messages,
  );
  for (const [index, call] of setupCalls.slice(0, 3).entries())
    await setupStore.execute(setupDecision, index, call, async () => JSON.stringify({ ok: true }));
  assert.ok(await finishRun({ run: setupRun, status: "failed", reason: "tool lookup" }));
  assert.ok(await resumeRun({ ...scope, runId: setupRun.id }));
  const setupOwner = await claimReadyRun("setup-replacement", 60_000);
  assert.equal(setupOwner?.id, setupRun.id);
  const setupProvider = scriptedProvider([{ content: "Project ready", toolCalls: [] }]);
  let extraDispatches = 0;
  const setupResult = await runtime.run({
    ...common,
    executionContext: { ...scope, runId: setupRun.id },
    messages: initial.messages,
    provider: setupProvider.provider,
    decisionStore: new PostgresRunDecisionStore(setupOwner!),
    tools: setupCalls.map(({ name }) => ({ ...tools[0]!, name })),
    isToolEnabled: (name) => name.startsWith("update_"),
    runTool: async () => {
      extraDispatches++;
      return "unsafe";
    },
  });
  assert.equal(setupResult.status, "completed", setupResult.content);
  assert.equal(extraDispatches, 0);
  assert.equal(setupProvider.requests.length, 1);
  assert.ok(setupProvider.requests[0]!.messages.at(-1)?.content.includes("tool_unavailable"));
  assert.ok(setupProvider.requests[0]!.tools.every((tool) => tool.name.startsWith("update_")));
  assert.ok(await finishRun({ run: setupOwner!, status: "completed", reason: "setup recovered" }));

  // A persisted malformed patch must resolve as invalid_input, then a corrected
  // call must still enter the normal approval path with its own operation key.
  const { CODING_TOOLS } = await import("../../coding/tools");
  const invalidRun = await newRun("malformed patch replay");
  const invalidStore = new PostgresRunDecisionStore(invalidRun);
  const malformed = {
    id: "bad-patch",
    name: "apply_patch",
    arguments: {
      path: "file.txt",
      ops: [
        { oldText: "a", newText: "b" },
        { oldText: "c", newText: "d" },
      ],
    },
  };
  await invalidStore.save({ content: "", toolCalls: [malformed] }, initial.messages);
  const corrected = {
    id: "fixed-patch",
    name: "apply_patch",
    arguments: {
      ops: malformed.arguments.ops.map((op) => ({ type: "replace", path: "file.txt", ...op })),
    },
  };
  const repairProvider = scriptedProvider([
    { content: "", toolCalls: [corrected] },
    { content: "Review unavailable.", toolCalls: [] },
  ]);
  const proposals: string[] = [];
  let mutations = 0;
  const repaired = await runtime.run({
    ...common,
    executionContext: { ...scope, runId: invalidRun.id },
    messages: initial.messages,
    provider: repairProvider.provider,
    decisionStore: new PostgresRunDecisionStore(invalidRun),
    tools: CODING_TOOLS.filter((tool) => tool.name === "apply_patch"),
    approvalBridge: {
      requiresApproval: () => true,
      prepare: async (call) => {
        proposals.push(call.id);
        return JSON.stringify({ ok: false, error: { code: "not_found" } });
      },
      resolve: async () => "pending",
    },
    runTool: async () => {
      mutations++;
      return "unsafe";
    },
  });
  assert.equal(repaired.status, "completed", repaired.content);
  const rejection = repairProvider.requests[0]!.messages.at(-1)!;
  assert.equal(rejection.toolCallId, malformed.id);
  assert.equal(JSON.parse(rejection.content).error.code, "invalid_input");
  assert.deepEqual(proposals, [corrected.id]);
  assert.equal(mutations, 0);
  assert.equal(await invalidStore.loadPending(), null);
  assert.ok(await finishRun({ run: invalidRun, status: "completed", reason: "patch corrected" }));

  // A lost result after a real PostgreSQL effect is ambiguous and must not trigger another mutation/model call.
  await sql`CREATE TABLE fixture_side_effects(run_id uuid NOT NULL)`;
  const ambiguousRun = await newRun("ambiguous effect");
  const ambiguousStore = new PostgresRunDecisionStore(ambiguousRun);
  const ambiguousCall = { id: "ambiguous-call", name: "apply_patch", arguments: {} };
  const ambiguousDecision = await ambiguousStore.save(
    { content: "", toolCalls: [ambiguousCall, { ...ambiguousCall, id: "must-not-dispatch-next" }] },
    initial.messages,
  );
  await assert.rejects(
    ambiguousStore.execute(ambiguousDecision, 0, ambiguousCall, async () => {
      await sql`INSERT INTO fixture_side_effects(run_id) VALUES(${ambiguousRun.id})`;
      throw new Error("Injected crash after effect before a definitive result");
    }),
    /definitive result/,
  );
  const noModelRequests = scriptedProvider([]);
  let unsafeDispatches = 0;
  const paused = await runtime.run({
    ...common,
    messages: initial.messages,
    provider: noModelRequests.provider,
    decisionStore: new PostgresRunDecisionStore(ambiguousRun),
    tools: [
      {
        name: "apply_patch",
        description: "Fixture effect",
        parameters: { type: "object", properties: {} },
      },
    ],
    runTool: async () => {
      unsafeDispatches++;
      return "must not execute";
    },
  });
  assert.equal(paused.status, "paused");
  assert.equal(paused.stopReason, "operation_uncertain");
  assert.equal(noModelRequests.requests.length, 0);
  assert.equal(unsafeDispatches, 0);
  assert.equal(
    (await sql`SELECT * FROM fixture_side_effects WHERE run_id=${ambiguousRun.id}`).length,
    1,
  );
  assert.ok(await finishRun({ run: ambiguousRun, status: "paused", reason: paused.stopReason! }));

  for (let i = 0; i < 3; i++)
    assert.equal(await resumeRun({ ...scope, runId: ambiguousRun.id }), false);
  assert.equal(
    (
      await sql`SELECT seq FROM coding_run_events
    WHERE run_id=${ambiguousRun.id} AND kind='run.resumed'`
    ).length,
    0,
  );

  const previewRun = await newRun("long patch preview");
  const previewStore = new PostgresRunDecisionStore(previewRun);
  const previewDecision = await previewStore.save(
    { content: "", toolCalls: [ambiguousCall] },
    initial.messages,
  );
  await assert.rejects(
    previewStore.execute(
      previewDecision,
      0,
      ambiguousCall,
      async () => {
        // Exercise a short controlled lease across a longer preview.
        for (let i = 0; i < 5; i++) {
          assert.ok(await renewLease(previewRun, 1000));
          await Bun.sleep(300);
        }
        assert.ok(await saveCheckpoint(previewRun, initial));
        throw new Error("preview disconnected before proposal");
      },
      undefined,
      "approval-preview",
    ),
    /definitive result/,
  );
  assert.ok(await finishRun({ run: previewRun, status: "paused", reason: "operation_uncertain" }));
  assert.ok(await resumeRun({ ...scope, runId: previewRun.id }));
  const previewOwner = await claimReadyRun("preview-replacement", 60_000);
  assert.equal(previewOwner?.id, previewRun.id);
  const resumedPreview = new PostgresRunDecisionStore(previewOwner!);
  await assert.rejects(
    resumedPreview.execute(previewDecision, 0, ambiguousCall, async () =>
      assert.fail("preview must not authorize a mutation"),
    ),
    /reconciliation/,
  );
  const previewError = JSON.stringify({ ok: false, error: { code: "backend_error" } });
  const prepared = await resumedPreview.execute(
    previewDecision,
    0,
    ambiguousCall,
    async () => previewError,
    undefined,
    "approval-preview",
  );
  assert.equal(prepared.output, previewError);
  const cached = await resumedPreview.execute(previewDecision, 0, ambiguousCall, async () =>
    assert.fail("failed preview must not apply files"),
  );
  assert.equal(cached.replayed, true);
  assert.equal(cached.output, previewError);
  await resumedPreview.complete(previewDecision);
  assert.ok(
    await finishRun({ run: previewOwner!, status: "completed", reason: "preview checked" }),
  );

  const lostRun = await newRun("lease lost before dispatch");
  const lostStore = new PostgresRunDecisionStore(lostRun);
  const reserved = await lostStore.save({ content: "", toolCalls: [stableCall] }, initial.messages);
  await sql`UPDATE coding_runs SET lease_expires_at=now()-interval '1 second' WHERE id=${lostRun.id}`;
  let lostOwnerDispatches = 0;
  await assert.rejects(
    lostStore.execute(reserved, 0, stableCall, async () => {
      lostOwnerDispatches++;
      return "unsafe";
    }),
    /ownership was lost/,
  );
  assert.equal(lostOwnerDispatches, 0);
  const newOwner = await claimReadyRun("new-operation-owner", 60_000);
  assert.ok(newOwner);
  assert.equal(newOwner.id, lostRun.id);
  const replacement = new PostgresRunDecisionStore(newOwner);
  const pendingDecision = await replacement.loadPending();
  assert.equal(pendingDecision?.id, reserved.id);
  await replacement.execute(
    pendingDecision!,
    0,
    { ...stableCall, id: "recovered-provider-id" },
    async () => "applied by current owner",
  );
  await replacement.complete(pendingDecision!);
  assert.ok(
    await finishRun({ run: newOwner, status: "completed", reason: "lease fencing verified" }),
  );
  const { createProject, findProject, projectToolRunner } = await import("../../coding/projects");
  const { reconcileToolEffects } = await import("../reconcile-effects");
  const { saveArtifact } = await import("../../artifacts");
  const domainScope = {
    orgId: scope.organizationId,
    userId: scope.userId,
    conversationId: scope.conversationId,
  };
  let projectRun = await newRun("project receipt");
  let projectStore = new PostgresRunDecisionStore(projectRun, (call, receipts) =>
    reconcileToolEffects(domainScope, call, receipts),
  );
  const projectCall = { id: "project-create-call", name: "start_project", arguments: {} };
  const projectDecision = await projectStore.save(
    { content: "", toolCalls: [projectCall] },
    initial.messages,
  );
  let projectCreates = 0;
  await assert.rejects(
    projectStore.execute(projectDecision, 0, projectCall, async () => {
      projectCreates++;
      await createProject({
        ...domainScope,
        agentId: scope.agentId,
        prompt: "Receipt fixture",
        stack: {
          profile: "html",
          label: "HTML",
          language: "javascript",
          styling: "css",
          packageManager: "none",
          applicationType: "web",
        },
      });
      throw new Error("Injected crash after project row commit before derived artifacts/result");
    }),
    /definitive result/,
  );
  const reconciledProject = await projectStore.execute(
    projectDecision,
    0,
    projectCall,
    async () => {
      projectCreates++;
      return "must not recreate";
    },
  );
  assert.equal(reconciledProject.replayed, true);
  assert.equal(projectCreates, 1);
  assert.ok(reconciledProject.recoveryState?.outputRevisionIds?.length);
  assert.equal(
    (await sql`SELECT id FROM coding_projects WHERE conversation_id=${scope.conversationId}`)
      .length,
    1,
  );
  await projectStore.complete(projectDecision);
  const project = await findProject(domainScope);
  assert.ok(project);
  assert.equal(project.revision, 0);
  const patchCall = {
    id: "project-patch-call",
    name: "apply_patch",
    arguments: { ops: [{ type: "write", path: "receipt.txt", content: "Receipt patch fixture" }] },
  };
  const patchDecision = await projectStore.save(
    { content: "", toolCalls: [patchCall] },
    initial.messages,
  );
  const patch = projectToolRunner(domainScope, project.revision);
  let patchInvocations = 0;
  await assert.rejects(
    projectStore.execute(patchDecision, 0, patchCall, async () => {
      patchInvocations++;
      assert.equal(JSON.parse(await patch(patchCall.name, patchCall.arguments)).ok, true);
      throw new Error("Injected crash after project revision commit");
    }),
    /definitive result/,
  );
  assert.ok(await finishRun({ run: projectRun, status: "paused", reason: "operation_uncertain" }));
  assert.ok(await resumeRun({ ...scope, runId: projectRun.id }));
  assert.equal(await resumeRun({ ...scope, runId: projectRun.id }), false);
  const patchOwner = await claimReadyRun("patch-replacement", 60_000);
  assert.equal(patchOwner?.id, projectRun.id);
  projectRun = patchOwner!;
  projectStore = new PostgresRunDecisionStore(projectRun, (call, receipts) =>
    reconcileToolEffects(domainScope, call, receipts),
  );
  assert.equal((await projectStore.loadPending())?.id, patchDecision.id);
  const reconciledPatch = await projectStore.execute(patchDecision, 0, patchCall, async () => {
    patchInvocations++;
    return "must not patch again";
  });
  assert.equal(reconciledPatch.replayed, true);
  assert.equal(patchInvocations, 1);
  assert.equal(JSON.parse(reconciledPatch.output).data.revision, 1);
  assert.equal((await findProject(domainScope))?.revision, 1);
  await projectStore.complete(patchDecision);
  const conflictCall = {
    ...patchCall,
    id: "project-conflict-call",
    arguments: {
      ops: [{ type: "write", path: "conflict.txt", content: "External revision fixture" }],
    },
  };
  const conflictDecision = await projectStore.save(
    { content: "", toolCalls: [conflictCall] },
    initial.messages,
  );
  const conflictPatch = projectToolRunner(domainScope, 1);
  await assert.rejects(
    projectStore.execute(conflictDecision, 0, conflictCall, async () => {
      assert.equal(
        JSON.parse(await conflictPatch(conflictCall.name, conflictCall.arguments)).ok,
        true,
      );
      throw new Error("Injected lost patch response");
    }),
    /definitive result/,
  );
  await sql`UPDATE coding_projects SET revision=revision+1 WHERE id=${project.id}`;
  await assert.rejects(
    projectStore.execute(conflictDecision, 0, conflictCall, async () => "unsafe"),
    /reconciliation is required/,
  );
  assert.ok(
    await finishRun({
      run: projectRun,
      status: "paused",
      reason: "project revision changed; manual reconciliation",
    }),
  );

  assert.equal(await resumeRun({ ...scope, runId: projectRun.id }), false);
  const receiptFenceRun = await newRun("receipt ownership fence");
  const receiptFence = new PostgresRunDecisionStore(receiptFenceRun);
  const fencedCall = {
    id: "fenced-artifact-call",
    name: "save_output_file",
    arguments: { name: "must-not-commit.txt", content: "Fenced fixture" },
  };
  const fencedDecision = await receiptFence.save(
    { content: "", toolCalls: [fencedCall] },
    initial.messages,
  );
  await assert.rejects(
    receiptFence.execute(fencedDecision, 0, fencedCall, async () => {
      await sql`UPDATE coding_runs SET lease_version=lease_version+1,lease_expires_at=now()-interval '1 second' WHERE id=${receiptFenceRun.id}`;
      await saveArtifact(domainScope, {
        ...fencedCall.arguments,
        kind: "document",
        sourceKey: "fenced-fixture",
      });
      return "must not commit";
    }),
    /ownership was lost/,
  );
  assert.equal(
    (
      await sql`SELECT id FROM chat_artifacts WHERE source_key='fenced-fixture' AND organization_id=${scope.organizationId}`
    ).length,
    0,
  );
  const fencedReplacement = await claimReadyRun("fenced-replacement", 60_000);
  assert.ok(fencedReplacement);
  assert.equal(fencedReplacement.id, receiptFenceRun.id);
  assert.ok(
    await finishRun({ run: fencedReplacement, status: "paused", reason: "fence verified" }),
  );
  const { createCodingApprovalProposal } = await import("../approval-proposals");
  const { describeChanges } = await import("../../coding/changes");
  const approvalRun = await newRun("approval receipt");
  const approvalStore = new PostgresRunDecisionStore(approvalRun, (call, receipts) =>
    reconcileToolEffects(domainScope, call, receipts),
  );
  const approvalCall = { ...patchCall, id: "approval-proposal-call" };
  const approvalDecision = await approvalStore.save(
    { content: "", toolCalls: [approvalCall] },
    initial.messages,
  );
  let proposalInvocations = 0;
  let approvalId = "";
  await assert.rejects(
    approvalStore.execute(approvalDecision, 0, approvalCall, async () => {
      proposalInvocations++;
      const proposal = await createCodingApprovalProposal({
        ...domainScope,
        agentId: scope.agentId,
        runId: approvalRun.id,
        call: approvalCall,
        workspaceId: "receipt-workspace",
        message: "Review fixture patch.",
        proposal: describeChanges([{ path: "receipt.txt", before: null, after: "Review fixture" }]),
      });
      approvalId = proposal.id;
      throw new Error("Injected crash after approval and diff commit before ledger result");
    }),
    /definitive result/,
  );
  for (const status of ["approved", "executed", "rejected", "expired", "failed"]) {
    await sql`UPDATE shell_approvals SET status=${status} WHERE id=${approvalId}`;
    await assert.rejects(
      approvalStore.execute(approvalDecision, 0, approvalCall, async () => "must not repropose"),
      /reconciliation is required/,
    );
  }
  await sql`UPDATE shell_approvals SET status='pending',expires_at=now()-interval '1 second' WHERE id=${approvalId}`;
  await assert.rejects(
    approvalStore.execute(approvalDecision, 0, approvalCall, async () => "must not repropose"),
    /reconciliation is required/,
  );
  await sql`UPDATE shell_approvals SET expires_at=now()+interval '30 minutes' WHERE id=${approvalId}`;
  const reconciledApproval = await approvalStore.execute(
    approvalDecision,
    0,
    approvalCall,
    async () => {
      proposalInvocations++;
      return "unsafe";
    },
  );
  assert.equal(reconciledApproval.replayed, true);
  assert.equal(reconciledApproval.recoveryState?.workspaceId, "receipt-workspace");
  assert.ok(JSON.parse(reconciledApproval.output).error.message.includes(approvalId));
  assert.equal(proposalInvocations, 1);
  assert.equal(
    (await sql`SELECT id FROM shell_approvals WHERE run_id=${approvalRun.id}`).length,
    1,
  );
  assert.equal(
    (await sql`SELECT id FROM coding_file_changes WHERE approval_id=${approvalId}`).length,
    1,
  );
  await approvalStore.complete(approvalDecision);
  assert.ok(
    await finishRun({
      run: approvalRun,
      status: "paused",
      reason: "approval receipt fixture verified",
    }),
  );

  const { CodingToolRuntime } = await import("../../coding/tools");
  const { MemoryWorkspace } = await import("../../coding/adapters/memory");
  const workspaceRun = await newRun("workspace lost response");
  const workspaceStore = new PostgresRunDecisionStore(workspaceRun, (call, receipts) =>
    reconcileToolEffects(domainScope, call, receipts),
  );
  let workspacesCreated = 0;
  const workspaceRuntime = new CodingToolRuntime(async () => {
    workspacesCreated++;
    // A remote resource exists, but its ID never reaches the caller.
    new MemoryWorkspace("lost-response-workspace", {});
    throw new Error("Injected external create success followed by transport failure");
  });
  const workspaceCall = { id: "lost-workspace-call", name: "workspace_create", arguments: {} };
  const workspaceDecision = await workspaceStore.save(
    { content: "", toolCalls: [workspaceCall] },
    initial.messages,
  );
  await assert.rejects(
    workspaceStore.execute(workspaceDecision, 0, workspaceCall, () =>
      workspaceRuntime.run(workspaceCall.name, workspaceCall.arguments, {
        ...domainScope,
        agentId: scope.agentId,
      }),
    ),
    /definitive result/,
  );
  const workspaceModel = scriptedProvider([]);
  const workspacePaused = await runtime.run({
    ...common,
    messages: initial.messages,
    provider: workspaceModel.provider,
    decisionStore: workspaceStore,
    tools: workspaceRuntime.tools,
    runTool: (call) =>
      workspaceRuntime.run(call.name, call.arguments, { ...domainScope, agentId: scope.agentId }),
  });
  assert.equal(workspacePaused.status, "paused");
  assert.equal(workspacePaused.stopReason, "operation_uncertain");
  assert.equal(workspaceModel.requests.length, 0);
  assert.equal(workspacesCreated, 1);
  assert.ok(
    await finishRun({ run: workspaceRun, status: "paused", reason: workspacePaused.stopReason! }),
  );
  const { decideCoding } = await import("../../coding/approval");
  const approvalEffectRun = await newRun("approval applied lost response");
  const proposalForEffect = await createCodingApprovalProposal({
    ...domainScope,
    agentId: scope.agentId,
    runId: approvalEffectRun.id,
    call: {
      id: "approval-effect-call",
      name: "command_run",
      arguments: { command: "npm install" },
    },
    workspaceId: "approval-effect-workspace",
    message: "Review fixture command.",
  });
  assert.ok(
    await finishRun({
      run: approvalEffectRun,
      status: "waiting",
      reason: "awaiting fixture approval",
    }),
  );
  const [approvalEffect] =
    await sql`SELECT * FROM shell_approvals WHERE id=${proposalForEffect.id}`;
  const runApproved = CodingToolRuntime.prototype.runApproved;
  let approvedEffects = 0;
  CodingToolRuntime.prototype.runApproved = async () => {
    approvedEffects++;
    throw new Error("Injected crash after external approval effect before result persistence");
  };
  try {
    // Production authorization requires the agent's codingTools entitlement.
    // First prove denial without it, then exercise concurrency with permission.
    await decideCoding(approvalEffect, true);
    assert.equal(approvedEffects, 0, "Disabled coding tools must not dispatch approval effects");
    assert.equal(
      (await sql`SELECT status FROM shell_approvals WHERE id=${proposalForEffect.id}`)[0].status,
      "pending",
    );
    await sql`UPDATE agents SET model_config=jsonb_set(COALESCE(model_config,'{}'::jsonb),'{codingTools}','true'::jsonb)
      WHERE id=${scope.agentId} AND organization_id=${scope.organizationId} AND owner_user_id=${scope.userId}`;
    const outcomes = await Promise.all([
      decideCoding(approvalEffect, true),
      decideCoding(approvalEffect, true),
    ]);
    assert.equal(approvedEffects, 1, "Concurrent approval requests must not duplicate dispatch");
    assert.ok(outcomes.some((outcome) => outcome?.includes("belum dapat dipastikan")));
    const [afterApproval] =
      await sql`SELECT status,execution_uncertain FROM shell_approvals WHERE id=${proposalForEffect.id}`;
    assert.equal(afterApproval.status, "failed");
    assert.equal(afterApproval.execution_uncertain, true);
    assert.equal(
      (await sql`SELECT status FROM coding_runs WHERE id=${approvalEffectRun.id}`)[0].status,
      "paused",
    );
    assert.equal(
      await resumeRun({ ...scope, runId: approvalEffectRun.id }),
      false,
      "Generic resume must not bypass an ambiguous approval effect",
    );
    await decideCoding(approvalEffect, true);
    assert.equal(approvedEffects, 1);
  } finally {
    CodingToolRuntime.prototype.runApproved = runApproved;
  }
  const killedRun = await newRun("forced process kill after artifact commit");
  const killedCall = {
    id: "killed-process-call",
    name: "save_output_file",
    arguments: {
      name: "killed-process-fixture.txt",
      content: "Committed before forced process termination.",
    },
  };
  const killedStore = new PostgresRunDecisionStore(killedRun);
  const killedDecision = await killedStore.save(
    { content: "", toolCalls: [killedCall] },
    initial.messages,
  );
  const child = spawn(
    process.execPath,
    [fileURLToPath(new URL("./crash-fixture.ts", import.meta.url))],
    {
      cwd: process.cwd(),
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        AGENT_CRASH_FIXTURE: JSON.stringify({
          owner: killedRun,
          decision: killedDecision,
          call: killedCall,
        }),
      },
      signal: AbortSignal.timeout(20_000),
    },
  );
  const exited = new Promise<number | null>((resolve, reject) => {
    child.once("exit", resolve);
    child.once("error", reject);
  });
  child.stderr.resume();
  const committed = new Promise<void>((resolve) => {
    let buffer = "";
    child.stdout.on("data", (chunk) => {
      buffer += chunk.toString();
      if (buffer.includes("effect_committed\n")) resolve();
    });
  });
  try {
    await Promise.race([
      committed,
      exited.then(() => {
        throw new Error("Crash fixture exited before its effect committed");
      }),
    ]);
    child.kill("SIGKILL");
    assert.notEqual(await exited, 0);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await exited.catch(() => undefined);
  }
  assert.equal(
    (await sql`SELECT status FROM agent_tool_executions WHERE run_id=${killedRun.id}`)[0].status,
    "running",
    "A killed process cannot mark its operation uncertain or completed",
  );
  await sql`UPDATE coding_runs SET lease_expires_at=now()-interval '1 second' WHERE id=${killedRun.id}`;
  const killedReplacement = await claimReadyRun("process-kill-replacement", 60_000);
  assert.ok(killedReplacement);
  assert.equal(killedReplacement.id, killedRun.id);
  let killedRedispatches = 0;
  const killedOutputs: string[] = [];
  const killedModel = scriptedProvider([
    { content: "Recovered after forced process termination.", toolCalls: [] },
  ]);
  const killedRecovered = await runtime.run({
    ...common,
    messages: initial.messages,
    provider: killedModel.provider,
    tools: [
      {
        name: killedCall.name,
        description: "Fixture artifact",
        parameters: {
          type: "object",
          properties: { name: { type: "string" }, content: { type: "string" } },
        },
      },
    ],
    decisionStore: new PostgresRunDecisionStore(killedReplacement, (call, receipts) =>
      reconcileToolEffects(domainScope, call, receipts),
    ),
    restoreToolState: async (state) => {
      killedOutputs.push(...(state.outputRevisionIds ?? []));
    },
    runTool: async () => {
      killedRedispatches++;
      return "must not mutate again";
    },
  });
  assert.equal(killedRecovered.status, "completed");
  assert.equal(killedRedispatches, 0);
  assert.equal(killedModel.requests.length, 1);
  assert.equal(killedOutputs.length, 1);
  assert.equal(
    (
      await sql`SELECT r.id FROM chat_artifact_revisions r JOIN chat_artifacts a ON a.id=r.artifact_id WHERE a.source_key='killed-process-fixture' AND a.organization_id=${scope.organizationId}`
    ).length,
    1,
  );
  assert.ok(
    await finishRun({
      run: killedReplacement,
      status: "completed",
      reason: "forced process kill recovery verified",
    }),
  );
  const { approvalSnapshot, finalizeApprovalResult, recoverPendingApprovalResults } = await import(
    "../../coding/approval-results"
  );
  const publicationRun = await newRun("approval publication recovery");
  const publicationCall = {
    id: "approval-publication-call",
    name: "apply_patch",
    arguments: {
      ops: [{ type: "write", path: "approval-proof.txt", content: "Definitive approved content." }],
    },
  };
  const publicationProposal = await createCodingApprovalProposal({
    ...domainScope,
    agentId: scope.agentId,
    runId: publicationRun.id,
    call: publicationCall,
    workspaceId: "publication-workspace",
    message: "Review publication fixture.",
  });
  const publicationHistory = [
    ...initial.messages,
    { role: "assistant" as const, content: "", toolCalls: [publicationCall] },
    {
      role: "tool" as const,
      name: publicationCall.name,
      toolCallId: publicationCall.id,
      content: publicationProposal.output,
    },
  ];
  assert.ok(
    await saveCheckpoint(publicationRun, {
      ...initial,
      messages: publicationHistory,
      mode: "agent",
      runtime: "openai-agents",
    }),
  );
  const [waitingMessage] =
    await sql`INSERT INTO messages(conversation_id,role,content,chat_mode) VALUES(${scope.conversationId},'assistant','Waiting for fixture approval.','agent') RETURNING id`;
  await sql`UPDATE coding_runs SET assistant_message_id=${waitingMessage.id},continuation=${sql.json({ encrypted: encryptSecret(JSON.stringify({ messages: publicationHistory, remaining: 25, mode: "agent", runtime: "openai-agents", model: initial.model })) })} WHERE id=${publicationRun.id}`;
  assert.ok(
    await finishRun({
      run: publicationRun,
      status: "waiting",
      reason: "publication fixture approval",
    }),
  );
  const [publicationApproval] =
    await sql`UPDATE shell_approvals SET status='approved',execution_uncertain=true,execution_owner=${randomUUID()},execution_version=execution_version+1,
      execution_expires_at=now()+interval '60 seconds' WHERE id=${publicationProposal.id} RETURNING *`;
  const publicationFiles = [
    { path: "approval-proof.txt", before: null, after: "Definitive approved content." },
  ];
  const publicationSnapshot = approvalSnapshot(
    publicationApproval,
    { ok: true, data: { applied: 1 } },
    describeChanges(publicationFiles),
    publicationFiles,
  );
  const approvalChild = spawn(
    process.execPath,
    [fileURLToPath(new URL("./approval-crash-fixture.ts", import.meta.url))],
    {
      cwd: process.cwd(),
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      signal: AbortSignal.timeout(20_000),
      env: {
        ...process.env,
        AGENT_APPROVAL_CRASH_FIXTURE: JSON.stringify({
          approval: publicationApproval,
          snapshot: publicationSnapshot,
        }),
      },
    },
  );
  const approvalExited = new Promise<number | null>((resolve, reject) => {
    approvalChild.once("exit", resolve);
    approvalChild.once("error", reject);
  });
  approvalChild.stderr.resume();
  const approvalCommitted = new Promise<void>((resolve) => {
    let buffer = "";
    approvalChild.stdout.on("data", (chunk) => {
      buffer += chunk.toString();
      if (buffer.includes("approval_result_committed\n")) resolve();
    });
  });
  try {
    await Promise.race([
      approvalCommitted,
      approvalExited.then(() => {
        throw new Error("Approval crash fixture exited before result commit");
      }),
    ]);
    approvalChild.kill("SIGKILL");
    assert.notEqual(await approvalExited, 0);
  } finally {
    if (approvalChild.exitCode === null && approvalChild.signalCode === null)
      approvalChild.kill("SIGKILL");
    await approvalExited.catch(() => undefined);
  }
  assert.equal(
    (
      await sql`SELECT execution_uncertain FROM shell_approvals WHERE id=${publicationProposal.id}`
    )[0].execution_uncertain,
    false,
  );
  assert.equal(
    (
      await sql`SELECT finalized_at FROM coding_approval_results WHERE approval_id=${publicationProposal.id}`
    )[0].finalized_at,
    null,
  );
  assert.equal(
    await finalizeApprovalResult({ ...domainScope, userId: randomUUID() }, publicationProposal.id),
    false,
  );
  await sql`UPDATE shell_approvals SET tool_args='{"tampered":true}'::jsonb WHERE id=${publicationProposal.id}`;
  await assert.rejects(
    finalizeApprovalResult(domainScope, publicationProposal.id),
    /proof does not match/,
  );
  await sql`UPDATE shell_approvals SET tool_args=${sql.json(publicationCall.arguments)} WHERE id=${publicationProposal.id}`;
  // Fail after source artifacts and diff were written, before the summary/continuation commit.
  await sql.unsafe(`CREATE FUNCTION fixture_fail_publication() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
    IF NEW.content LIKE 'Perubahan tersimpan.%' THEN RAISE EXCEPTION 'Injected publication transaction failure'; END IF;
    RETURN NEW; END $$`);
  await sql.unsafe(
    `CREATE TRIGGER fixture_fail_publication BEFORE INSERT ON messages FOR EACH ROW EXECUTE FUNCTION fixture_fail_publication()`,
  );
  await assert.rejects(
    finalizeApprovalResult(domainScope, publicationProposal.id),
    /Injected publication/,
  );
  assert.equal(
    (
      await sql`SELECT id FROM chat_artifacts WHERE source_key='workspace:publication-workspace:approval-proof.txt'`
    ).length,
    0,
    "Partial publication must roll back artifacts with its message/checkpoint",
  );
  assert.equal(
    (
      await sql`SELECT id FROM coding_file_changes WHERE approval_id=${publicationProposal.id} AND stage='applied'`
    ).length,
    0,
  );
  assert.equal(
    (await sql`SELECT status FROM coding_runs WHERE id=${publicationRun.id}`)[0].status,
    "waiting",
  );
  await sql.unsafe(`DROP TRIGGER fixture_fail_publication ON messages`);
  await sql.unsafe(`DROP FUNCTION fixture_fail_publication()`);
  await Promise.all([
    recoverPendingApprovalResults(),
    finalizeApprovalResult(domainScope, publicationProposal.id),
  ]);
  const [publicationReady] =
    await sql`SELECT status,checkpoint_version FROM coding_runs WHERE id=${publicationRun.id}`;
  assert.equal(publicationReady.status, "queued");
  assert.equal(await finalizeApprovalResult(domainScope, publicationProposal.id), false);
  await recoverPendingApprovalResults();
  assert.equal(
    (await sql`SELECT checkpoint_version FROM coding_runs WHERE id=${publicationRun.id}`)[0]
      .checkpoint_version,
    publicationReady.checkpoint_version,
  );
  assert.equal(
    (await sql`SELECT run_id FROM fixture_side_effects WHERE run_id=${publicationRun.id}`).length,
    1,
    "Publication recovery cannot repeat approval execution",
  );
  assert.equal(
    (
      await sql`SELECT seq FROM coding_run_events WHERE run_id=${publicationRun.id} AND kind='run.resumed'`
    ).length,
    1,
  );
  assert.equal(
    (
      await sql`SELECT id FROM coding_file_changes WHERE approval_id=${publicationProposal.id} AND stage='applied'`
    ).length,
    1,
  );
  const [publishedResult] =
    await sql`SELECT message_id FROM coding_approval_results WHERE approval_id=${publicationProposal.id}`;
  assert.ok(publishedResult.message_id);
  assert.equal(
    (
      await sql`SELECT revision_id FROM chat_message_artifacts WHERE message_id=${publishedResult.message_id} AND kind='output'`
    ).length,
    1,
  );
  assert.equal(
    (
      await sql`SELECT r.id FROM chat_artifact_revisions r JOIN chat_artifacts a ON a.id=r.artifact_id WHERE a.source_key='workspace:publication-workspace:approval-proof.txt'`
    ).length,
    1,
  );
  const publishedOwner = await claimReadyRun("publication-replacement", 60_000);
  assert.ok(publishedOwner);
  assert.equal(publishedOwner.id, publicationRun.id);
  const publishedCheckpoint = await loadLatestCheckpoint(publishedOwner);
  assert.ok(publishedCheckpoint);
  assert.equal(publishedCheckpoint.outputRevisionIds?.length, 1);
  assert.equal(JSON.parse(publishedCheckpoint.messages.at(-1)!.content).ok, true);
  const publishedModel = scriptedProvider([
    { content: "Approval finalized without re-execution.", toolCalls: [] },
  ]);
  const publishedDone = await runtime.run({
    ...common,
    messages: publishedCheckpoint.messages,
    provider: publishedModel.provider,
    decisionStore: new PostgresRunDecisionStore(publishedOwner),
    runTool: async () => {
      throw new Error("Approved operation must not execute again");
    },
  });
  assert.equal(publishedDone.status, "completed");
  assert.equal(publishedModel.requests.length, 1);
  assert.ok(
    await finishRun({
      run: publishedOwner,
      status: "completed",
      reason: "durable approval finalization verified",
    }),
  );
  const { recoverExpiredInlineApprovals } = await import("../../coding/approval");
  const inlineFixture = await newRun("inline approval lease recovery");
  assert.ok(
    await finishRun({
      run: inlineFixture,
      status: "paused",
      reason: "inline approval lease fixture",
    }),
  );
  await sql`UPDATE coding_runs SET persistent=false,completion_reason='approval_ready' WHERE id=${inlineFixture.id}`;
  const inlineClaims = await Promise.all(
    ["one", "two"].map((owner) =>
      resumeRun({
        ...scope,
        runId: inlineFixture.id,
        inlineLease: { owner: `inline-approval-${owner}`, milliseconds: 60_000 },
      }),
    ),
  );
  const inlineClaim = inlineClaims.find((claim) => claim && claim.status === "running");
  assert.equal(inlineClaims.filter(Boolean).length, 1);
  assert.ok(inlineClaim && inlineClaim.status === "running" && inlineClaim.lease);
  const inlineOld = inlineClaim.lease;
  const inlineStore = new PostgresRunDecisionStore(inlineOld);
  const inlineCall = { id: "inline-recovered-call", name: "read", arguments: {} };
  const inlineDecision = await inlineStore.save(
    { content: "", toolCalls: [inlineCall] },
    initial.messages,
  );
  await sql`UPDATE coding_runs SET lease_expires_at=now()-interval '1 second' WHERE id=${inlineOld.id}`;
  await recoverExpiredInlineApprovals({ ...domainScope, userId: randomUUID() });
  assert.equal(
    (await sql`SELECT status FROM coding_runs WHERE id=${inlineOld.id}`)[0].status,
    "running",
  );
  await recoverExpiredInlineApprovals(domainScope);
  assert.equal(
    (await sql`SELECT status FROM coding_runs WHERE id=${inlineOld.id}`)[0].status,
    "paused",
  );
  assert.equal(await saveCheckpoint(inlineOld, initial), null);
  let oldInlineDispatches = 0;
  await assert.rejects(
    inlineStore.execute(inlineDecision, 0, inlineCall, async () => {
      oldInlineDispatches++;
      return "unsafe";
    }),
    /ownership was lost/,
  );
  assert.equal(oldInlineDispatches, 0);
  const inlineNew = await resumeRun({
    ...scope,
    runId: inlineOld.id,
    inlineLease: { owner: "inline-approval-replacement", milliseconds: 60_000 },
  });
  assert.ok(inlineNew && inlineNew.status === "running" && inlineNew.lease);
  assert.ok(inlineNew.lease.leaseVersion > inlineOld.leaseVersion);
  let inlineDispatches = 0;
  const inlineModel = scriptedProvider([
    { content: "Inline approval continuation recovered.", toolCalls: [] },
  ]);
  const inlineDone = await runtime.run({
    ...common,
    messages: inlineNew.state.messages,
    provider: inlineModel.provider,
    decisionStore: new PostgresRunDecisionStore(inlineNew.lease),
    runTool: async () => {
      inlineDispatches++;
      return "Recovered read.";
    },
  });
  assert.equal(inlineDone.status, "completed");
  assert.equal(inlineDispatches, 1);
  assert.equal(inlineModel.requests.length, 1);
  assert.ok(
    await finishRun({
      run: inlineNew.lease,
      status: "completed",
      reason: "inline lease recovery verified",
    }),
  );
  // Kill the actual HTTP server + worker after definitive proof, while publication is fenced off.
  await sql`CREATE TABLE fixture_http_approval_effects(conversation_id uuid NOT NULL)`;
  const token = randomUUID();
  await sql`INSERT INTO sessions(user_id,token_hash,expires_at) VALUES(${scope.userId},${sha256(token)},now()+interval '1 hour')`;
  const [restartAgent] =
    await sql`INSERT INTO agents(organization_id,owner_user_id,name,model_config)
    VALUES(${scope.organizationId},${scope.userId},'Restart fixture',${sql.json({ provider: "custom", model: "fixture", codingTools: true })}) RETURNING id`;
  await sql`INSERT INTO llm_credentials(organization_id,agent_id,provider,encrypted_key)
    VALUES(${scope.organizationId},${restartAgent.id},'custom',${encryptSecret("isolated-fixture-key")})`;
  const servers: { child: ChildProcess; exited: Promise<number | null> }[] = [];
  let serverStarts = 0;
  const startServer = async () => {
    const promptVersion = serverStarts++ === 0 ? "verify-results-v1" : "baseline";
    const child = spawn(
      process.execPath,
      [fileURLToPath(new URL("./approval-server-fixture.ts", import.meta.url))],
      {
        cwd: process.cwd(),
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
        signal: AbortSignal.timeout(30_000),
        env: {
          ...process.env,
          AGENT_APPROVAL_SERVER_FIXTURE: "1",
          KATAKU_EVAL_ENABLED: "false",
          AGENT_APPROVAL_CONTROL_TOKEN: token,
          KATAKU_PROMPT_VERSION: promptVersion,
          AGENT_RUNTIME: "openai-agents",
          AGENT_PERSISTENT_ENABLED: "true",
          AGENT_WORKER_POLL_MS: "50",
          AGENT_HEARTBEAT_MS: "1000",
          AGENT_LEASE_MS: "5000",
        },
      },
    );
    const exited = new Promise<number | null>((resolve, reject) => {
      child.once("exit", resolve);
      child.once("error", reject);
    });
    servers.push({ child, exited });
    child.stderr.resume();
    const ready = new Promise<number>((resolve) => {
      let buffer = "";
      child.stdout.on("data", (chunk) => {
        buffer = (buffer + chunk.toString()).slice(-16000);
        const match = buffer.match(/approval_server_ready:(\d+)/);
        if (match) resolve(Number(match[1]));
      });
    });
    const port = await Promise.race([
      ready,
      exited.then(() => {
        throw new Error("Approval server fixture exited before listening");
      }),
    ]);
    return { child, exited, port };
  };
  try {
    let server = await startServer();
    const http = async (path: string, body?: object) => {
      const response = await fetch(`http://127.0.0.1:${server.port}${path}`, {
        method: body ? "POST" : "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          "X-Organization-Id": scope.organizationId,
          "Content-Type": "application/json",
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(20_000),
      });
      assert.ok(response.ok, `Restart fixture HTTP ${response.status}`);
      return (await response.json()) as any;
    };
    const settingsPath = `/api/agents/${restartAgent.id}/quality`;
    const before = await http(settingsPath);
    assert.equal(before.settings.evaluate, false);
    const settings = { trace: false, sampleRate: 0.35, evaluate: true, protect: "enforce", rules: ["synthetic-output"] };
    const saveSettings = (data: object) => fetch(`http://127.0.0.1:${server.port}${settingsPath}`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${token}`, "X-Organization-Id": scope.organizationId,
        "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
    assert.equal((await saveSettings({ ...settings, sampleRate: 2 })).status, 400);
    assert.equal((await saveSettings({ ...settings, rules: [] })).status, 400);
    assert.equal((await saveSettings({ ...settings, rules: ["unlisted"] })).status, 400);
    assert.equal((await saveSettings(settings)).status, 200);
    assert.deepEqual((await http(settingsPath)).settings, settings);
    assert.equal((await http(`/api/agents/${scope.agentId}/quality`)).settings.evaluate, false);
    const started = await http("/api/chat", {
      agentId: restartAgent.id,
      mode: "agent",
      content: "Approval server restart fixture",
    });
    const restartRunId = started.runId as string;
    const restartConversation = started.conversationId as string;
    assert.ok(restartRunId && restartConversation);
    let waiting = false;
    for (let i = 0; i < 200; i++) {
      const [r] = await sql`SELECT status,lease_owner FROM coding_runs WHERE id=${restartRunId}`;
      if (r.status === "waiting" && r.lease_owner === null) {
        waiting = true;
        break;
      }
      await Bun.sleep(50);
    }
    assert.ok(waiting, "Initial worker must durably pause for approval");
    const { decodeCheckpoint } = await import("../checkpoint");
    const promptAt = async (id: string) => {
      const [row] =
        await sql`SELECT c.encrypted_state FROM agent_checkpoints c JOIN coding_runs r ON c.run_id=r.id AND c.version=r.checkpoint_version WHERE r.id=${id}`;
      return decodeCheckpoint(row.encrypted_state).promptVersion;
    };
    assert.equal(await promptAt(restartRunId), "verify-results-v1");
    const proposals = await http(`/api/conversations/${restartConversation}/shell-approvals`);
    assert.equal(proposals.approvals.length, 1);
    const restartApprovalId = proposals.approvals[0].id as string;
    // Block only finalization in this disposable fixture database. The shared
    // conversation lock is also needed by approval claim and proof persistence.
    await sql.unsafe(`CREATE FUNCTION fixture_hold_finalization() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.finalized_at IS NOT NULL AND OLD.finalized_at IS NULL THEN
          PERFORM pg_advisory_xact_lock(hashtextextended('fixture-finalize:' || NEW.approval_id::text,0));
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER fixture_hold_finalization BEFORE UPDATE ON coding_approval_results
        FOR EACH ROW EXECUTE FUNCTION fixture_hold_finalization();`);
    const finalizationLock = `fixture-finalize:${restartApprovalId}`;
    const blocker = postgres(url.href, { max: 1, onnotice: () => {} });
    await blocker`SELECT pg_advisory_lock(hashtextextended(${finalizationLock},0))`;
    try {
      const deciding = http(`/api/shell-approvals/${restartApprovalId}/decide`, {
        decision: "approved",
      }).catch(() => null);
      let proof = false;
      for (let i = 0; i < 200; i++) {
        if (
          (
            await sql`SELECT approval_id FROM coding_approval_results WHERE approval_id=${restartApprovalId}`
          ).length
        ) {
          proof = true;
          break;
        }
        await Bun.sleep(50);
      }
      assert.ok(proof, "Definitive approval proof must commit before process termination");
      assert.equal(
        (
          await sql`SELECT finalized_at FROM coding_approval_results WHERE approval_id=${restartApprovalId}`
        )[0].finalized_at,
        null,
      );
      server.child.kill("SIGKILL");
      assert.notEqual(await server.exited, 0);
      await deciding;
    } finally {
      await blocker`SELECT pg_advisory_unlock(hashtextextended(${finalizationLock},0))`;
      await blocker.end();
    }
    server = await startServer();
    assert.deepEqual((await http(settingsPath)).settings, settings);
    let completed = false;
    for (let i = 0; i < 200; i++) {
      const [r] = await sql`SELECT status,lease_owner FROM coding_runs WHERE id=${restartRunId}`;
      if (r.status === "completed" && r.lease_owner === null) {
        completed = true;
        break;
      }
      await Bun.sleep(50);
    }
    assert.ok(
      completed,
      "Fresh server/worker must publish the saved result and continue the same run",
    );
    assert.equal(
      await promptAt(restartRunId),
      "verify-results-v1",
      "Pending run must retain candidate after rollback",
    );
    const newRun = await http("/api/chat", {
      agentId: restartAgent.id,
      mode: "plan",
      content: "AQ rollback new run",
      forceNew: true,
    });
    assert.ok(newRun.runId);
    assert.equal(await promptAt(newRun.runId), "baseline", "New run must use rolled-back version");
    assert.equal(
      (
        await sql`SELECT conversation_id FROM fixture_http_approval_effects WHERE conversation_id=${restartConversation}`
      ).length,
      1,
    );
    assert.equal(
      (
        await sql`SELECT id FROM messages WHERE conversation_id=${restartConversation} AND content='Perintah selesai. Lihat hasilnya di terminal.'`
      ).length,
      1,
    );
    assert.equal(
      (
        await sql`SELECT seq FROM coding_run_events WHERE run_id=${restartRunId} AND kind='command.exit'`
      ).length,
      1,
    );
    const restoredThread = await http(`/api/conversations/${restartConversation}/messages`);
    assert.equal(
      restoredThread.messages.at(-1).content,
      "Recovered after a full server and worker restart.",
    );
    for (let i = 0; i < 200; i++) {
      const [row] = await sql`SELECT status FROM coding_runs WHERE id=${newRun.runId}`;
      if (row.status === "completed") break;
      await Bun.sleep(50);
    }
    assert.equal(
      (await sql`SELECT status FROM coding_runs WHERE id=${newRun.runId}`)[0].status,
      "completed",
    );
    let evaluationVisible=false;
    for(let i=0;i<60;i++){
      const report=await http("/api/agent-quality/evaluations");
      if(report.evaluations.some((e:any)=>e.run_id===restartRunId)){
        assert.ok(report.evaluations.every((e:any)=>e.organization_id===scope.organizationId&&e.user_id===scope.userId));
        evaluationVisible=true;break;
      }
      await Bun.sleep(100);
    }
    assert.ok(evaluationVisible,"Authenticated HTTP endpoint should expose automatic run evaluation");
    await http("/fixture/drain", {});
    assert.equal(await server.exited, 0, "Graceful worker/server shutdown must exit successfully");
  } finally {
    for (const server of servers) {
      if (server.child.exitCode === null && server.child.signalCode === null)
        server.child.kill("SIGKILL");
      await server.exited.catch(() => undefined);
    }
  }
  const { readRuntimeMetrics } = await import("../observability");
  const metrics = await readRuntimeMetrics(24);
  assert.equal(metrics.ready, true);
  if (!metrics.ready) throw new Error("Migrated fixture must support runtime metrics");
  assert.ok(metrics.runs.some((row) => row.runtime === "legacy"));
  assert.ok(metrics.runs.some((row) => row.runtime === "openai-agents"));
  assert.ok(metrics.requests.length > 0, "Model accounting must be visible in aggregate metrics");
  assert.equal(metrics.checkpointFailures, null, "Missing telemetry must remain unknown");
  console.log(
    "SDK recovery smoke passed: PostgreSQL decision/session recovery, artifact process kill, atomic approval publication, full HTTP server/worker restart, ambiguous-effect pause, and ownership fencing",
  );
} finally {
  await close?.();
  await root`DROP DATABASE ${root(database)} WITH (FORCE)`;
  await root.end();
}
