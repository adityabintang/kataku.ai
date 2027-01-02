import { test, expect } from "bun:test";
import { evaluateLive } from "./live-eval";
test("real run evaluation preserves unknown correctness and catches failed success claims", () => {
  const good = evaluateLive({ status: "completed", mode: "plan", answer: "A plan", events: [] });
  expect(good.verdict).toBe("unknown");
  expect(good.checks[0].verdict).toBe("pass");
  const bad = evaluateLive({
    status: "completed",
    mode: "agent",
    answer: "File berhasil dibuat",
    events: [{ name: "apply_patch", status: "failed" }],
  });
  expect(bad.verdict).toBe("unknown");
  expect(bad.checks[1].reason).toBe("potential_success_claim_conflict");
  expect(evaluateLive({ status: "failed", mode: "chat", events: [] }).reason).toBe("run_failed");
});
