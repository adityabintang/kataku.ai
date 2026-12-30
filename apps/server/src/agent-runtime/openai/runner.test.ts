import { expect, test } from "bun:test";
import { Agent, Usage, tool, type Model, type ModelResponse } from "@openai/agents";
import { z } from "zod";
import { createSdkRunner } from "./runner";

test("pinned SDK runs 100 sequential tool rounds under Bun with Zod 4 and maxTurns null", async () => {
  let requests = 0;
  let active = 0;
  let peak = 0;
  const executed: number[] = [];
  const model: Model = {
    async getResponse(): Promise<ModelResponse> {
      const turn = requests++;
      return {
        usage: new Usage({ requests: 1, inputTokens: 10, outputTokens: 2, totalTokens: 12 }),
        output:
          turn < 100
            ? [
                {
                  type: "function_call",
                  callId: `poc-${turn}`,
                  name: "record_step",
                  arguments: JSON.stringify({ step: turn }),
                },
              ]
            : [
                {
                  type: "message",
                  role: "assistant",
                  status: "completed",
                  content: [{ type: "output_text", text: "PoC complete." }],
                },
              ],
      };
    },
    async *getStreamedResponse() {
      throw new Error("Non-streaming PoC");
    },
  };
  const agent = new Agent({
    name: "kataku-runtime-poc",
    model,
    tools: [
      tool({
        name: "record_step",
        description: "Record a fixture step",
        parameters: z.object({ step: z.number() }),
        execute: async ({ step }) => {
          active++;
          peak = Math.max(peak, active);
          await Promise.resolve();
          executed.push(step);
          active--;
          return "recorded";
        },
      }),
    ],
  });
  const runner = createSdkRunner();
  expect(runner.config.tracingDisabled).toBe(true);
  expect(runner.config.modelSettings?.retry?.maxRetries).toBe(0);
  const result = await runner.run(agent, "Run the fixture.", { maxTurns: null });
  expect(result.finalOutput).toBe("PoC complete.");
  expect(requests).toBe(101);
  expect(executed).toEqual(Array.from({ length: 100 }, (_, index) => index));
  expect(peak).toBe(1);
});
