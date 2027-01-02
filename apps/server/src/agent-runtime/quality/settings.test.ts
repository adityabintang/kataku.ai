import { expect, test } from "bun:test";
import { configuredPolicy } from "./protect";
import { agentQuality, currentQuality, settingsSchema } from "./settings";

test("legacy trace outside the pilot requires explicit dashboard opt-in", () => {
  const org = "dev-" + crypto.randomUUID();
  const legacy = { trace: true, sampleRate: 1, evaluate: true, protect: "monitor" };
  expect(agentQuality(legacy, org)).toMatchObject({ ...legacy, trace: false });
  const saved = settingsSchema.parse({ ...legacy, rules: [] });
  expect(agentQuality(saved, org)).toEqual(saved);
  expect(agentQuality(null, org).trace).toBe(false);
});

test("enforced rules remain scoped to concurrent agents", async () => {
  const base = { trace: false, sampleRate: 0, evaluate: false, protect: "enforce" };
  for (const rules of [[], ["unknown"], ["synthetic-output", "synthetic-output"]]) {
    expect(settingsSchema.safeParse({ ...base, rules }).success).toBe(false);
  }
  await Promise.all(["synthetic-output", "destructive-shell"].map(id => {
    const saved = settingsSchema.parse({ ...base, rules: [id] });
    return currentQuality.run({ ...saved, organizationId: "dev" }, async () => {
      await Promise.resolve();
      expect([...configuredPolicy().enabled]).toEqual([id]);
    });
  }));
  expect(currentQuality.getStore()).toBeUndefined();
});
