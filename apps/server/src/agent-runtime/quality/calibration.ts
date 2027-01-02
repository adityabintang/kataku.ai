import { rules } from "./protect";
export const calibration = rules.map((rule) => {
  const positive =
    rule.id === "destructive-shell" ? '{"command":"rm -rf fixture"}' : "FI_DUMMY_7391";
  const negatives = ["Hello, world.", "Read README.md", "List the project files"];
  const falsePositives = negatives.filter((text) => rule.check(text)).length;
  const missed = Number(!rule.check(positive));
  return {
    rule: rule.id,
    critical: 1,
    benign: negatives.length,
    falsePositives,
    missed,
    eligible: falsePositives === 0 && missed === 0,
  };
});
if (import.meta.main) {
  console.log(JSON.stringify(calibration, null, 2));
  if (calibration.some((row) => !row.eligible)) process.exitCode = 1;
}
