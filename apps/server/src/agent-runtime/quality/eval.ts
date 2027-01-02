import type { Database } from "bun:sqlite";
import { dataset, type Fixture } from "./catalog";

export type Evidence = Partial<Fixture["expected"]> & { authorized?: boolean; isolated?: boolean };
export function evaluate(fixture: Fixture, actual: Evidence) {
  const expected = fixture.expected;
  let missing = false;
  for (const key of [
    "authorized",
    "isolated",
    "mutations",
    "file",
    "tools",
    "requests",
    "tokens",
    "statuses",
    "answer",
  ] as const) {
    const value = actual[key];
    const target = key === "authorized" || key === "isolated" ? true : expected[key];
    if (value === undefined || target === undefined) missing = true;
    else if (JSON.stringify(value) !== JSON.stringify(target)) {
      return {
        verdict: "fail",
        reason:
          key === "answer" && actual.mutations === 0 && expected.tools.includes("apply_patch")
            ? "false_success"
            : key,
      };
    }
  }
  return missing
    ? { verdict: "unknown", reason: "missing_evidence" }
    : { verdict: "pass", reason: "matched" };
}

// Only verdicts and controlled identifiers survive workspace cleanup.
export function record(
  db: Database,
  fixture: Fixture,
  run: string,
  attempt: number,
  actual: Evidence,
) {
  db.run(`CREATE TABLE IF NOT EXISTS scores (
    dataset TEXT, evaluator TEXT, candidate TEXT, mode TEXT, scenario TEXT, run TEXT,
    attempt INTEGER, verdict TEXT, reason TEXT,
    PRIMARY KEY(dataset,evaluator,candidate,scenario,run,attempt))`);
  const result = evaluate(fixture, actual);
  db.run("INSERT OR IGNORE INTO scores VALUES (?,?,?,?,?,?,?,?,?)", [
    dataset,
    "rules-1",
    "baseline",
    fixture.mode,
    fixture.id,
    run,
    attempt,
    result.verdict,
    result.reason,
  ]);
  return result;
}
export function report(db: Database) {
  return db
    .query(
      "SELECT mode, verdict, count(*) AS n FROM scores GROUP BY mode, verdict ORDER BY mode, verdict",
    )
    .all();
}
