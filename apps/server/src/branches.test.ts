import { expect, test } from "bun:test";
import { latestLeaf, type TreeNode, versionsFor, visibleRuns, waitForStoppingRun } from "./branches";

const node = (id: string, parentId: string | null, role: string, createdAt: number): TreeNode => ({
  id,
  parentId,
  role,
  createdAt,
});

// u1 → a1 → u2 → a2, with a1 retried (a1b) and then continued (u3).
const tree = [
  node("u1", null, "user", 1),
  node("a1", "u1", "assistant", 2),
  node("u2", "a1", "user", 3),
  node("a2", "u2", "assistant", 4),
  node("a1b", "u1", "assistant", 5),
  node("u3", "a1b", "user", 6),
];

test("switching to a version opens its newest continuation", () => {
  expect(latestLeaf(tree, "a1")).toBe("a2");
  expect(latestLeaf(tree, "a1b")).toBe("u3");
});

test("versions are siblings with the same role, including alternative first prompts", () => {
  expect(versionsFor(tree, ["u1", "a1b", "u3"]).get("a1b")).toEqual({ ids: ["a1", "a1b"], index: 1 });
  expect(versionsFor(tree, ["u1", "a1b", "u3"]).has("u1")).toBe(false);
  const edited = [...tree, node("u1b", null, "user", 7)];
  expect(versionsFor(edited, ["u1b"]).get("u1b")).toEqual({ ids: ["u1", "u1b"], index: 1 });
});

test("runs from other versions are hidden and only the newest unanswered run is kept", () => {
  const run = (id: string, assistantMessageId: string | null, promptMessageId: string | null) => ({
    id,
    assistantMessageId,
    promptMessageId,
  });
  const runs = [
    run("old-answer", "a1", "u1"),
    run("failed-first", null, "u1"),
    run("failed-second", null, "u1"),
    run("retried", "a1b", "u1"),
    run("legacy", null, null),
  ];
  expect(visibleRuns(runs, new Set(["u1", "a1b"])).map((item) => item.id)).toEqual([
    "failed-second",
    "retried",
    "legacy",
  ]);
});

test("a retry waits for a stopping run, but not forever", async () => {
  let checks = 0;
  const stopsOnThirdCheck = (async () => (++checks < 3 ? [{}] : [])) as never;
  await waitForStoppingRun("c", 5_000, stopsOnThirdCheck);
  expect(checks).toBe(3);

  const neverStops = (async () => [{}]) as never;
  const started = Date.now();
  await waitForStoppingRun("c", 300, neverStops);
  expect(Date.now() - started).toBeGreaterThanOrEqual(300);
});
