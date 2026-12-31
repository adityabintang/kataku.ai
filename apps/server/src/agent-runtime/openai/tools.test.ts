import { expect, test } from "bun:test";
import { Agent } from "@openai/agents";
import type { AgentRuntimeInput } from "../runtime";
import { scriptedProvider } from "../testing/scripted-provider";
import { KatakuModel } from "./model";
import { createSdkRunner } from "./runner";
import { createSdkTools } from "./tools";
import { OpenAIAgentRuntime } from "./runtime";
import type { RunDecision, RunDecisionStore } from "../decisions";

const parameters = {
  type: "object",
  properties: { path: { type: "string", minLength: 1 } },
  required: ["path"],
  additionalProperties: false,
};
function fixture(runTool: AgentRuntimeInput["runTool"]): AgentRuntimeInput {
  return {
    messages: [],
    tools: [{ name: "read", description: "Read fixture", parameters }],
    apiKey: "fixture",
    model: "fixture",
    provider: scriptedProvider([]).provider,
    maxRounds: 3,
    executionContext: {
      organizationId: "org-a",
      userId: "user-a",
      agentId: "agent-a",
      conversationId: "conversation-a",
    },
    runTool,
  };
}

test("JSON schema stays unchanged and invalid arguments never reach Kataku dispatch", async () => {
  let dispatched = 0;
  const input = fixture(async () => {
    dispatched++;
    return "ok";
  });
  const tools = createSdkTools(input);
  expect(tools[0]!.parameters as unknown).toEqual(parameters);
  for (const args of [{}, { path: 3 }, { path: "" }, { path: "a", unexpected: true }]) {
    const source = scriptedProvider([
      { content: "", toolCalls: [{ id: "bad", name: "read", arguments: args }] },
    ]);
    const agent = new Agent({
      name: "validation",
      model: new KatakuModel({ ...input, provider: source.provider }),
      tools,
    });
    await expect(createSdkRunner().run(agent, "Invalid.")).rejects.toThrow();
  }
  expect(dispatched).toBe(0);
});

test("multiple SDK calls are sequential and keep original call IDs, args and scoped runner", async () => {
  const calls: string[] = [];
  let active = 0;
  let peak = 0;
  const input = fixture(async (call) => {
    active++;
    peak = Math.max(peak, active);
    await new Promise((resolve) => setTimeout(resolve, 2));
    calls.push(`${input.executionContext!.organizationId}:${call.id}:${call.arguments.path}`);
    active--;
    return "read";
  });
  const source = scriptedProvider([
    {
      content: "",
      toolCalls: [
        { id: "first", name: "read", arguments: { path: "one" } },
        { id: "second", name: "read", arguments: { path: "two" } },
      ],
    },
    { content: "Done.", toolCalls: [] },
  ]);
  const agent = new Agent({
    name: "sequential",
    model: new KatakuModel({ ...input, provider: source.provider }),
    tools: createSdkTools(input),
  });
  const result = await createSdkRunner().run(agent, "Read.");
  expect(result.finalOutput).toBe("Done.");
  expect(calls).toEqual(["org-a:first:one", "org-a:second:two"]);
  expect(peak).toBe(1);
});

test("a scoped permission rejection is returned as a failure and unavailable tools cannot dispatch", async () => {
  let dispatched = 0;
  const input = fixture(async () => {
    dispatched++;
    return JSON.stringify({ ok: false, error: { code: "forbidden", message: "Wrong tenant" } });
  });
  for (const name of ["read", "command_run"]) {
    const source = scriptedProvider([
      { content: "", toolCalls: [{ id: "denied", name, arguments: { path: "README.md" } }] },
      { content: "Denied.", toolCalls: [] },
    ]);
    const agent = new Agent({
      name: "scoped",
      model: new KatakuModel({ ...input, provider: source.provider }),
      tools: createSdkTools(input),
    });
    if (name === "read") {
      await createSdkRunner().run(agent, "Read.");
      expect(source.requests[1]!.messages.at(-1)?.content).toContain("forbidden");
    } else await expect(createSdkRunner().run(agent, "Mutate in Plan mode.")).rejects.toThrow();
  }
  expect(dispatched).toBe(1);
});

test("cancellation between queued calls prevents the next dispatch", async () => {
  const controller = new AbortController();
  const calls: string[] = [];
  const input = {
    ...fixture(async (call) => {
      calls.push(call.id);
      controller.abort();
      return "done";
    }),
    signal: controller.signal,
  };
  const source = scriptedProvider([
    {
      content: "",
      toolCalls: [
        { id: "first", name: "read", arguments: { path: "one" } },
        { id: "second", name: "read", arguments: { path: "two" } },
      ],
    },
  ]);
  const agent = new Agent({
    name: "cancel",
    model: new KatakuModel({ ...input, provider: source.provider }),
    tools: createSdkTools(input),
  });
  await expect(
    createSdkRunner().run(agent, "Read.", { signal: controller.signal }),
  ).rejects.toThrow();
  expect(calls).toEqual(["first"]);
});

for (const browserEnabled of [false, true]) {
  test(`invalid browser args become a recorded failure and can be repaired (browser ${browserEnabled ? "on" : "off"})`, async () => {
    const bad = {
      id: "bad-browser",
      name: "computer_use",
      arguments: { action: "open_url", url: "https://quotes.toscrape.com/js/", fullPage: true },
    };
    const fixed = {
      ...bad,
      id: "fixed-browser",
      arguments: { action: "open_url", url: bad.arguments.url },
    };
    // Model-decision replay models the persisted pending call from the failed run.
    let pending: RunDecision | null = {
      id: "decision-1",
      step: 1,
      messages: [{ role: "user", content: "Read a public source." }],
      result: { content: "", toolCalls: [bad] },
    };
    let step = 1;
    const recorded: Array<{ id: string; output: string }> = [];
    const ledger: RunDecisionStore = {
      loadPending: async () => pending,
      save: async (result, messages) =>
        (pending = { id: `decision-${++step}`, step, result, messages }),
      execute: async (_decision, _position, call, invoke) => {
        const output = await invoke();
        recorded.push({ id: call.id, output });
        return { output, replayed: false };
      },
      complete: async () => {
        pending = null;
      },
    };
    const source = scriptedProvider([
      { content: "", toolCalls: [fixed] },
      { content: "Read complete.", toolCalls: [] },
    ]);
    const dispatched: string[] = [];
    const approvalChecks: string[] = [];
    const result = await new OpenAIAgentRuntime().run({
      ...fixture(async (call) => {
        dispatched.push(call.id);
        return "Halaman: Quotes\nURL: https://quotes.toscrape.com/js/";
      }),
      messages: pending.messages,
      tools: [
        {
          name: "computer_use",
          description: "Read public sources",
          parameters: {
            type: "object",
            properties: {
              action: {
                type: "string",
                enum: browserEnabled ? ["open_url", "screenshot"] : ["open_url"],
              },
              url: { type: "string" },
              ...(browserEnabled ? { fullPage: { type: "boolean", enum: [false] } } : {}),
            },
            ...(browserEnabled ? {} : { required: ["url"], additionalProperties: false }),
          },
        },
      ],
      provider: source.provider,
      decisionStore: ledger,
      approvalBridge: {
        requiresApproval: (call) => {
          approvalChecks.push(call.id);
          return false;
        },
        prepare: async () => {
          throw new Error("Browser validation must not create approval");
        },
        resolve: async () => "pending",
      },
    });
    expect(result.status).toBe("completed");
    expect(result.content).toBe("Read complete.");
    expect(dispatched).toEqual([fixed.id]);
    expect([...new Set(approvalChecks)]).toEqual([fixed.id]);
    expect(recorded.map((entry) => entry.id)).toEqual([bad.id, fixed.id]);
    expect(JSON.parse(recorded[0]!.output).error.code).toBe("invalid_input");
    expect(source.requests[0]!.messages.at(-1)?.toolCallId).toBe(bad.id);
    expect(source.requests[0]!.messages.at(-1)?.content).toContain("No browser action executed");
    expect(result.toolEvents.map((entry) => entry.status)).toEqual(["failed", "done"]);
    expect(await ledger.loadPending()).toBeNull();
  });
}
