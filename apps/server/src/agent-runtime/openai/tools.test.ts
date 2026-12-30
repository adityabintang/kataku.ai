import { expect, test } from "bun:test";
import { Agent } from "@openai/agents";
import type { AgentRuntimeInput } from "../runtime";
import { scriptedProvider } from "../testing/scripted-provider";
import { KatakuModel } from "./model";
import { createSdkRunner } from "./runner";
import { createSdkTools } from "./tools";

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
