import { expect, test } from "bun:test";
import { Agent } from "@openai/agents";
import { KatakuModel } from "./model";
import { createSdkRunner } from "./runner";
import { inMemoryHistoryStore, KatakuSession } from "./session";
import { scriptedProvider } from "../testing/scripted-provider";

test("Session supports isolated history reads, append, pop, clear and stable identity", async () => {
  const session = new KatakuSession(
    "run-fixture",
    inMemoryHistoryStore([{ role: "user", content: "First" }]),
  );
  expect(await session.getSessionId()).toBe("run-fixture");
  const detached = await session.getItems();
  detached.length = 0;
  expect(await session.getItems()).toHaveLength(1);
  await session.addItems([{ role: "user", content: "Second" }]);
  expect(await session.getItems(1)).toEqual([{ role: "user", content: "Second" }]);
  expect(await session.getItems(0)).toEqual([]);
  expect(await session.popItem()).toEqual({ role: "user", content: "Second" });
  await session.replaceHistoryWithCompaction([{ role: "system", content: "Summary" }]);
  expect(await session.getItems()).toEqual([{ role: "system", content: "Summary" }]);
  await session.clearSession();
  expect(await session.getItems()).toEqual([]);
});

test("Session refuses a write after version/lease ownership changes", async () => {
  const session = new KatakuSession("run-fixture", {
    read: async () => ({ version: 1, items: [] }),
    compareAndSet: async () => false,
  });
  await expect(session.addItems([{ role: "user", content: "Must not write" }])).rejects.toThrow(
    "lease was lost",
  );
});

test("Runner uses Session as its single input history source across recovery", async () => {
  const store = inMemoryHistoryStore([{ role: "user", content: "Original objective" }]);
  const first = scriptedProvider([{ content: "First answer", toolCalls: [] }]);
  const runner = createSdkRunner();
  const model = (source: typeof first) =>
    new KatakuModel({ provider: source.provider, apiKey: "private-fixture-key", model: "fixture" });
  await runner.run(new Agent({ name: "session", model: model(first) }), [], {
    session: new KatakuSession("run", store),
  });
  expect(first.requests[0]!.messages).toEqual([{ role: "user", content: "Original objective" }]);
  const recovered = scriptedProvider([{ content: "Second answer", toolCalls: [] }]);
  await createSdkRunner().run(
    new Agent({ name: "session", model: model(recovered) }),
    [{ role: "user", content: "Continue" }],
    { session: new KatakuSession("run", store) },
  );
  const sent = recovered.requests[0]!.messages;
  expect(sent.filter((m) => m.content === "Original objective")).toHaveLength(1);
  expect(sent.filter((m) => m.content === "First answer")).toHaveLength(1);
  expect(sent.filter((m) => m.content === "Continue")).toHaveLength(1);
});
