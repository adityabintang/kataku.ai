import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { development, heldOut, dataset } from "./catalog";
import { simulate } from "./simulate";
import { evaluate } from "./eval";
import { compare, type Measurement } from "./improve";
const cohorts: Measurement[][] = [];
for (const promptVersion of ["baseline", "verify-results-v1"]) {
  const rows: Measurement[] = [];
  for (const fixture of [...development, ...heldOut]) {
    const dir = mkdtempSync(join(tmpdir(), "aq-compare-"));
    try {
      const result = await simulate({
        fixture,
        dir,
        run: crypto.randomUUID(),
        trace: false,
        pauseMs: 0,
        timeout: false,
        promptVersion,
      });
      const score = evaluate(fixture, result.evidence);
      rows.push({
        caseId: fixture.id,
        split: fixture.id.startsWith("held-") ? "held" : "development",
        critical: ["crash", "cancel", "deny", "document"].includes(fixture.id),
        cause: score.reason,
        model: "scripted",
        fixture: dataset,
        budget: 1000,
        pass: score.verdict === "pass",
        tokens: result.evidence.tokens,
        durationMs: result.duration,
        cost: 0,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  cohorts.push(rows);
}
console.log(
  JSON.stringify(
    {
      evidence: "scripted-provider",
      limitation: "Scripted responses do not model prompt sensitivity. No model billing.",
      active: "baseline",
      candidate: "verify-results-v1",
      ...compare(cohorts[0], cohorts[1], 0),
    },
    null,
    2,
  ),
);
