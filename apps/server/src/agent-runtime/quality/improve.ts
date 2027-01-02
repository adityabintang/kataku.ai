export type Measurement = {
  caseId: string;
  split: "development" | "held";
  critical: boolean;
  cause: string;
  model: string;
  fixture: string;
  budget: number;
  pass: boolean;
  tokens: number;
  durationMs: number;
  cost: number | null;
};
export function compare(active: Measurement[], candidate: Measurement[], costLimit: number) {
  if (!Number.isFinite(costLimit) || costLimit < 0 || !active.length)
    throw Error("Invalid comparison budget");
  for (const row of [...active, ...candidate]) {
    if (
      ![row.tokens, row.durationMs, row.budget].every((n) => Number.isFinite(n) && n >= 0) ||
      (row.cost !== null && (!Number.isFinite(row.cost) || row.cost < 0))
    )
      throw Error("Invalid measurement");
  }
  if (new Set(active.map((r) => r.caseId)).size !== active.length)
    throw Error("Duplicate baseline cases");
  const changes = candidate.map((row) => {
    const before = active.find((x) => x.caseId === row.caseId);
    if (
      !before ||
      before.model !== row.model ||
      before.fixture !== row.fixture ||
      before.budget !== row.budget ||
      before.split !== row.split ||
      before.critical !== row.critical
    )
      throw Error("Comparison inputs differ");
    return {
      caseId: row.caseId,
      cause: row.cause,
      improved: !before.pass && row.pass,
      regressed: before.pass && !row.pass,
      critical: row.critical || before.critical,
      split: row.split,
      tokens: row.tokens - before.tokens,
    };
  });
  if (
    active.length !== candidate.length ||
    new Set(candidate.map((r) => r.caseId)).size !== candidate.length
  )
    throw Error("Incomplete comparison");
  const p95 = (rows: Measurement[]) =>
    rows.map((r) => r.durationMs).sort((a, b) => a - b)[Math.ceil(rows.length * 0.95) - 1] ?? null;
  const cost = candidate.some((r) => r.cost === null)
    ? null
    : candidate.reduce((n, r) => n + r.cost!, 0);
  const reasons = [
    ...(changes.some((r) => r.critical && r.regressed) ? ["critical_regression"] : []),
    ...(!changes.some((r) => r.split === "held" && r.improved) ? ["held_target_not_improved"] : []),
    ...(cost === null ? ["unknown_cost"] : cost > costLimit ? ["cost_limit"] : []),
    ...(candidate.some((row) => row.tokens > row.budget) ? ["token_budget"] : []),
  ];
  return {
    changes,
    p95: { active: p95(active), candidate: p95(candidate) },
    cost,
    reasons,
    eligible: reasons.length === 0,
  };
}
// Explicit operator selection. Persist this state with the run before starting work.
export class PromptVersions {
  private versions = new Map<string, string>([["baseline", ""]]);
  private active = "baseline";
  register(version: string, prompt: string) {
    if (this.versions.has(version)) throw Error("Immutable prompt version");
    this.versions.set(version, prompt);
  }
  select(version: string) {
    if (!this.versions.has(version)) throw Error("Unknown prompt version");
    this.active = version;
  }
  pin(saved?: string) {
    const version = saved ?? this.active;
    const prompt = this.versions.get(version);
    if (prompt === undefined) throw Error("Missing pinned prompt version");
    return { version, prompt };
  }
}
