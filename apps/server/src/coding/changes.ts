import { createHash } from "node:crypto";
import { structuredPatch } from "diff";
import { sanitizeOutput } from "./workspace";
import { redactRunText } from "./agent-run";

export type Change = {
  path: string;
  action: string;
  added: number;
  removed: number;
  patch: string;
};
export type Contents = { path: string; before: string | null; after: string | null };

export function describeChanges(files: Contents[]) {
  let budget = 96000;
  const hash = createHash("sha256");
  const changes = files.map(({ path, before, after }) => {
    hash.update(JSON.stringify([path, before, after]));
    const action = after === null ? "Hapus" : before === null ? "Buat" : "Ubah";
    const diff = structuredPatch(path, path, before ?? "", after ?? "", undefined, undefined, {
      context: 3,
      timeout: 100,
    });
    const lines =
      diff?.hunks.flatMap((h) => [
        `@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@`,
        ...h.lines,
      ]) ?? [];
    const added = lines.filter((l) => l.startsWith("+")).length;
    const removed = lines.filter((l) => l.startsWith("-")).length;
    const sensitive = /(^|\/)(\.env|\.git\/|.*\.(pem|key)$|id_rsa|credentials|secrets?\.)/i.test(
      path,
    );
    const patch = sensitive
      ? "Isi file sensitif disembunyikan."
      : !diff || budget <= 0
        ? "Diff terlalu besar."
        : sanitizeOutput(redactRunText(lines.join("\n")), budget).text;
    budget -= patch.length;
    return { path, action, added, removed, patch };
  });
  return { changes, version: hash.digest("hex") };
}
