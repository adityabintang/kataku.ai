import { describe, expect, test } from "bun:test";
import type { LLMMessage } from "../llm";
import { AgentRuntimeRegistry } from "./registry";
import { runtimeScenarios } from "./testing/scenarios";
import { scriptedProvider } from "./testing/scripted-provider";
import type { RuntimeCheckpointMetadata } from "./runtime";

for (const name of ["legacy", "openai-agents"] as const) {
  describe(`runtime migration fixtures (${name})`, () => {
    const runtime = new AgentRuntimeRegistry().get(name);
    for (const scenario of runtimeScenarios) {
      test(scenario.id, async () => {
        const script = scriptedProvider(scenario.responses);
        const controller = new AbortController();
        const executed: string[] = [];
        const checkpoints: LLMMessage[][] = [];
        const checkpointMetadata: (RuntimeCheckpointMetadata | undefined)[] = [];
        const text: string[] = [];
        const reasoning: string[] = [];
        const result = await runtime.run({
          messages: structuredClone(scenario.messages),
          tools: structuredClone(scenario.tools),
          provider: script.provider,
          apiKey: "fixture-only",
          model: "fixture-model",
          maxRounds: 3,
          pauseForApproval: true,
          clarificationToolName: "ask_clarification",
          signal: controller.signal,
          runTool: async (call) => {
            executed.push(call.id);
            const output = scenario.outputs[call.id];
            if (output === undefined) throw new Error(`Unexpected side effect: ${call.name}`);
            if (scenario.abortAfterTool) controller.abort();
            return output;
          },
          onModelText: async (delta) => {
            text.push(delta);
          },
          onModelReasoning: async (delta) => {
            reasoning.push(delta);
          },
          onRoundComplete: async (messages, _round, metadata) => {
            checkpoints.push(structuredClone(messages));
            checkpointMetadata.push(structuredClone(metadata));
          },
        });
        expect(result.status).toBe(scenario.expected.status);
        if (scenario.expected.content) expect(result.content).toBe(scenario.expected.content);
        expect(executed).toEqual(scenario.expected.executed);
        expect(script.requests).toHaveLength(scenario.expected.requests);
        // SDK persists the final answer before completing its durable decision.
        // Legacy only checkpoints tool rounds. Preserve and verify that extra
        // recovery boundary instead of removing it to match legacy counts.
        const finalCheckpoint = name === "openai-agents" && result.status === "completed";
        expect(checkpoints).toHaveLength(scenario.expected.checkpointCount + Number(finalCheckpoint));
        if (finalCheckpoint) {
          const saved = checkpoints.at(-1)!;
          const metadata = checkpointMetadata.at(-1)!;
          expect(metadata.finalAnswer).toBe(result.content);
          expect(saved.at(-1)).toMatchObject({ role: "assistant", content: result.content });
          const recovery = scriptedProvider([]);
          const resumed = await runtime.resume({
            messages: saved,
            tools: scenario.tools,
            provider: recovery.provider,
            apiKey: "fixture-only",
            model: "fixture-model",
            maxRounds: 3,
            checkpoint: { ...metadata, objective: "fixture", messages: saved,
              model: { provider: "fixture", id: "fixture-model" }, round: result.rounds },
            runTool: async () => { throw new Error("Final checkpoint must not redispatch tools"); },
          }, { messages: saved });
          expect(resumed.status).toBe("completed");
          expect(resumed.content).toBe(result.content);
          expect(recovery.requests).toHaveLength(0);
        }
        expect(script.remaining()).toBe(0);
        if (scenario.id === "tool-and-streaming") {
          expect(reasoning.join("")).toBe("Checking the fixture.");
          expect(text.join("")).toBe("Fixture complete.");
          expect(script.requests[1]!.messages.at(-1)).toMatchObject({
            role: "tool",
            toolCallId: "fixture-read",
            content: "Fixture README",
          });
          // Checkpoint recovery reuses the tool result and proceeds directly to the final answer.
          const recovery = scriptedProvider([scenario.responses[1]!]);
          const resumed = await runtime.resume(
            {
              messages: structuredClone(checkpoints[0]!),
              tools: scenario.tools,
              provider: recovery.provider,
              apiKey: "fixture-only",
              model: "fixture-model",
              maxRounds: 3,
              runTool: async () => {
                throw new Error("Recovery must not re-execute the completed tool");
              },
            },
            { messages: structuredClone(checkpoints[0]!) },
          );
          expect(resumed.status).toBe("completed");
          expect(resumed.content).toBe("Fixture complete.");
          expect(recovery.requests).toHaveLength(1);
        }
      });
    }
  });
}

test("SDK restores checkpoint output/workspace context before requesting a model and pauses on inaccessible context", async () => {
  const runtime = new AgentRuntimeRegistry().get("openai-agents");
  for (const available of [true, false]) {
    const script = scriptedProvider([{ content: "Context restored.", toolCalls: [] }]);
    let restored = false;
    const result = await runtime.run({
      messages: [{ role: "user", content: "Continue" }],
      tools: [],
      apiKey: "fixture",
      model: "fixture",
      maxRounds: 1,
      initialToolState: { workspaceId: "stored-workspace", outputRevisionIds: ["stored-output"] },
      restoreToolState: async (state) => {
        expect(state.workspaceId).toBe("stored-workspace");
        expect(state.outputRevisionIds).toEqual(["stored-output"]);
        if (!available) throw new Error("Access revoked or workspace unavailable");
        restored = true;
      },
      provider: {
        chat: async (...args) => {
          expect(restored).toBe(true);
          return script.provider.chat(...args);
        },
      },
      runTool: async () => {
        throw new Error("No tool should dispatch");
      },
    });
    expect(result.status).toBe(available ? "completed" : "paused");
    expect(script.requests).toHaveLength(available ? 1 : 0);
    if (!available) expect(result.stopReason).toBe("operation_uncertain");
  }
});
