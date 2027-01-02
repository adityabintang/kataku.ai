import { test, expect } from "bun:test";
import { evaluateLive, evaluatorVersion } from "./live-eval";
import { evaluationSpan, identity, sampledTrace } from "./observe";

test("evaluation uses the run's sampling bucket and exports controlled checks only", () => {
  const trace = identity("org", "run", "key");
  const bucket = parseInt(trace.slice(0, 8), 16) / 2 ** 32;
  expect(sampledTrace("org", "run", "key", bucket)).toBeUndefined();
  expect(sampledTrace("org", "run", "key", 1)).toBe(trace);
  const result = evaluateLive({
    status: "completed",
    mode: "agent",
    answer: "berhasil dibuat PRIVATE_CONTENT",
    events: [{ name: "PRIVATE_TOOL", status: "failed" }],
  });
  const metadata = {
    created_at: "2027-01-02T00:00:00.123456Z",
    mode: "agent",
    organization_id: "org",
    user_id: "user",
  };
  const span = evaluationSpan(trace, evaluatorVersion, result, performance.now(), metadata);
  expect(span.traceId).toBe(trace);
  expect(JSON.stringify(span)).not.toContain("PRIVATE");
  const attrs = Object.fromEntries(span.attributes.map(a => [a.key, a.value.stringValue]));
  expect(attrs["eval.verdict"]).toBe("unknown");
  expect(JSON.parse(attrs["eval.checks"]!)).toEqual(result.checks);
  for (const [key, value] of Object.entries(metadata)) expect(attrs[`eval.${key}`]).toBe(value);
  expect(attrs["eval.execution.verdict"]).toBe("pass");
  expect(attrs["eval.tool_consistency.reason"]).toBe("potential_success_claim_conflict");
});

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
