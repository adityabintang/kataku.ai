import { test, expect } from "bun:test";
import { qualityControl, stopQuality } from "./control";
import { BatchQueue, qualityConfig, type Span } from "./export";
test("shutdown stops queued export and new evaluation", async () => {
  let requests = 0;
  const queue = new BatchQueue(async (spans) => {
    requests++;
    return { status: 200, rejected: 0 };
  });
  queue.push({} as Span);
  try {
    stopQuality();
    queue.push({} as Span);
    await queue.flush();
    expect(requests).toBe(0);
    expect(queue.counts.dropped).toBe(2);
    expect(qualityConfig({ NODE_ENV: "test", KATAKU_EVAL_ENABLED: "true" }).evaluate).toBe(false);
    expect(qualityControl.draining).toBe(true);
  } finally {
    qualityControl.exporting = true;
    qualityControl.evaluating = true;
    qualityControl.draining = false;
  }
});
