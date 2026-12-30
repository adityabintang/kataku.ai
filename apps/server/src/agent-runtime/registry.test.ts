import { expect, test } from "bun:test";
import { AgentRuntimeRegistry } from "./registry";
import { LegacyAgentRuntime } from "./legacy";
import { configuredRuntimeName, parseRuntimeName } from "./runtime";
import { scriptedProvider } from "./testing/scripted-provider";

test("SDK is the new-run default while missing historical runtime remains legacy", () => {
  const registry = new AgentRuntimeRegistry();
  expect(registry.get().name).toBe("openai-agents");
  expect(configuredRuntimeName(undefined)).toBe("openai-agents");
  expect(configuredRuntimeName("  ")).toBe("openai-agents");
  expect(configuredRuntimeName("legacy")).toBe("legacy");
  expect(parseRuntimeName(undefined)).toBe("legacy");
  expect(parseRuntimeName("openai-agents")).toBe("openai-agents");
  expect(() => registry.get("other")).toThrow("Unknown AGENT_RUNTIME");
  expect(registry.get("openai-agents").name).toBe("openai-agents");
  expect(() => new AgentRuntimeRegistry([new LegacyAgentRuntime()]).get("openai-agents")).toThrow(
    "not registered",
  );
  expect(
    () => new AgentRuntimeRegistry([new LegacyAgentRuntime(), new LegacyAgentRuntime()]),
  ).toThrow("Duplicate");
});

test("legacy adapter supports run and history resume without changing callbacks", async () => {
  const runtime = new AgentRuntimeRegistry().get("legacy");
  const script = scriptedProvider([{ content: "Resumed.", toolCalls: [] }]);
  const result = await runtime.resume(
    {
      messages: [],
      tools: [],
      provider: script.provider,
      apiKey: "fixture",
      model: "fixture",
      maxRounds: 3,
      runTool: async () => {
        throw new Error("Unexpected tool");
      },
    },
    { messages: [{ role: "user", content: "Continue." }] },
  );
  expect(result.status).toBe("completed");
  expect(result.content).toBe("Resumed.");
  expect(script.requests[0]!.messages).toEqual([{ role: "user", content: "Continue." }]);
});
