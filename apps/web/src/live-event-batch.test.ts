/// <reference types="bun-types" />
import { expect, test } from "bun:test";
import { createEventBatch } from "./live-event-batch";

test("a replay burst publishes once, preserving every event in order", async () => {
  const published: number[][] = [];
  const batch = createEventBatch<number>(events => { published.push(events); }, 5);
  for (let i = 0; i < 10_000; i++) batch.add(i);
  expect(published).toHaveLength(0);
  await Bun.sleep(20);
  expect(published).toHaveLength(1);
  expect(published[0]).toEqual(Array.from({ length: 10_000 }, (_, i) => i));
  batch.add(10_000);
  await Bun.sleep(20);
  expect(published[1]).toEqual([10_000]);
  batch.dispose();
});

test("leaving a conversation cancels its queued updates", async () => {
  const published: number[][] = [];
  const batch = createEventBatch<number>(events => { published.push(events); }, 5);
  batch.add(1);
  batch.dispose();
  batch.add(2);
  await Bun.sleep(20);
  expect(published).toEqual([]);
});
