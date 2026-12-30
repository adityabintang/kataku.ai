import { expect, test } from "bun:test";
import { Agent, tool } from "@openai/agents";
import { z } from "zod";
import { config } from "../../config";
import { encryptSecret, decryptSecret } from "../../crypto";
import type { AgentCheckpointState } from "../types";
import { scriptedProvider } from "../testing/scripted-provider";
import { KatakuModel } from "./model";
import { createSdkRunner } from "./runner";
import {
  checkpointRuntime,
  hasAmbiguousPendingOperations,
  restoreSdkCheckpoint,
  sdkCheckpointMetadata,
} from "./state";

const context = {
  organizationId: "org",
  userId: "user",
  agentId: "agent",
  conversationId: "conversation",
};
const checkpoint = (extra: Partial<AgentCheckpointState> = {}): AgentCheckpointState => ({
  ...sdkCheckpointMetadata(),
  objective: "Fixture",
  messages: [{ role: "user", content: "Fixture" }],
  model: { provider: "custom", id: "fixture" },
  round: 0,
  ...extra,
});

test("old checkpoints keep legacy routing and unknown runtimes fail closed", () => {
  expect(checkpointRuntime(null)).toBe("legacy");
  expect(checkpointRuntime({})).toBe("legacy");
  expect(checkpointRuntime(sdkCheckpointMetadata())).toBe("openai-agents");
  expect(() => checkpointRuntime({ runtime: "unknown" as "legacy" })).toThrow("Unknown");
});

test("incompatible SDK state falls back only when no pending side effect is ambiguous", async () => {
  const model = new KatakuModel({
    provider: scriptedProvider([]).provider,
    apiKey: "private-fixture",
    model: "fixture",
  });
  const agent = new Agent({ name: "state", model });
  const safe = checkpoint({
    ...sdkCheckpointMetadata("not valid SDK JSON"),
    sdkVersion: "incompatible",
  });
  expect((await restoreSdkCheckpoint(agent, safe, context)).strategy).toBe("history");
  const pending = checkpoint({
    ...sdkCheckpointMetadata("not valid SDK JSON"),
    messages: [
      {
        role: "assistant",
        content: "",
        toolCalls: [{ id: "pending", name: "mutate", arguments: {} }],
      },
    ],
  });
  expect(hasAmbiguousPendingOperations(pending.messages)).toBe(true);
  await expect(restoreSdkCheckpoint(agent, pending, context)).rejects.toThrow("pending effects");
  pending.messages.push({
    role: "tool",
    name: "mutate",
    toolCallId: "pending",
    content: JSON.stringify({ error: { code: "approval_required" } }),
  });
  await expect(restoreSdkCheckpoint(agent, pending, context)).rejects.toThrow("pending effects");
  pending.messages.at(-1)!.content = JSON.stringify({ ok: true });
  expect((await restoreSdkCheckpoint(agent, pending, context)).strategy).toBe("history");
  await expect(
    restoreSdkCheckpoint(agent, checkpoint({ runtime: undefined }), context),
  ).rejects.toThrow("legacy");
});

test("native SDK approval state round-trips encrypted without credentials and resumes with current context", async () => {
  const previousKey = config.encryptionKey;
  config.encryptionKey = Buffer.alloc(32, 7).toString("base64");
  try {
    let effects = 0;
    const first = scriptedProvider([
      { content: "", toolCalls: [{ id: "approved-effect", name: "mutate", arguments: {} }] },
    ]);
    const createAgent = (source: typeof first) =>
      new Agent({
        name: "durable-fixture",
        model: new KatakuModel({
          provider: source.provider,
          apiKey: "private-fixture-key-never-serialize",
          model: "fixture",
        }),
        tools: [
          tool({
            name: "mutate",
            description: "Fixture effect",
            parameters: z.object({}),
            needsApproval: true,
            execute: async () => {
              effects++;
              return "applied";
            },
          }),
        ],
      });
    const agent = createAgent(first);
    const run = await createSdkRunner().run(agent, "Apply fixture.");
    expect(effects).toBe(0);
    expect(run.interruptions).toHaveLength(1);
    const snapshot = run.state.toString({ includeTracingApiKey: false });
    expect(snapshot).not.toContain("private-fixture-key-never-serialize");
    const durable = checkpoint({
      ...sdkCheckpointMetadata(snapshot),
      documentBases: ["revision-fixture"],
      workspaceId: "workspace-fixture",
    });
    const encrypted = encryptSecret(JSON.stringify(durable));
    expect(encrypted).not.toContain("Apply fixture");
    const decoded = JSON.parse(decryptSecret(encrypted)) as AgentCheckpointState;
    const source = scriptedProvider([{ content: "Applied.", toolCalls: [] }]);
    const rebuilt = createAgent(source);
    const restored = await restoreSdkCheckpoint(rebuilt, decoded, context);
    expect(restored.strategy).toBe("run-state");
    if (restored.strategy !== "run-state") throw new Error("Expected native RunState");
    const pending = restored.state.getInterruptions();
    expect(pending).toHaveLength(1);
    restored.state.approve(pending[0]!);
    const result = await createSdkRunner().run(rebuilt, restored.state);
    expect(result.finalOutput).toBe("Applied.");
    expect(effects).toBe(1);
    expect(source.requests).toHaveLength(1);
    expect(decoded.documentBases).toEqual(["revision-fixture"]);
    expect(decoded.workspaceId).toBe("workspace-fixture");
  } finally {
    config.encryptionKey = previousKey;
  }
});
