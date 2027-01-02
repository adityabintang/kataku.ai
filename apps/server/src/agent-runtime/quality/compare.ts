import { readFile } from "node:fs/promises";
import { compare, type Measurement } from "./improve";
const [active, candidate, limit] = process.argv.slice(2);
if (!active || !candidate || !limit)
  throw Error("Usage: bun quality/compare.ts active.json candidate.json costLimit");
const result = compare(
  JSON.parse(await readFile(active, "utf8")) as Measurement[],
  JSON.parse(await readFile(candidate, "utf8")) as Measurement[],
  Number(limit),
);
console.log(JSON.stringify(result, null, 2));
if (!result.eligible) process.exitCode = 1;
