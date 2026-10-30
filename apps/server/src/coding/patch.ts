import type { PatchOp } from "./types";
import { relativeToRoot, resolveWorkspacePath, WorkspaceError } from "./workspace";

export interface PlannedChange {
  abs: string;
  rel: string;
  action: "write" | "delete";
  content?: string;
  created: boolean;
}

/**
 * Validates every op against current file contents before anything is written,
 * so a failing op leaves the workspace untouched.
 */
export async function planPatch(
  root: string,
  ops: PatchOp[],
  readText: (abs: string) => Promise<string | null>,
): Promise<PlannedChange[]> {
  const staged = new Map<string, string | null>();
  const created = new Set<string>();
  const load = async (abs: string): Promise<string | null> =>
    staged.has(abs) ? (staged.get(abs) ?? null) : readText(abs);

  for (const [i, op] of ops.entries()) {
    const abs = resolveWorkspacePath(root, op.path);
    if (abs === root.replace(/\/+$/, "")) {
      throw new WorkspaceError(
        "invalid_input",
        `op ${i}: path must be a file, not the workspace root.`,
      );
    }
    const current = await load(abs);
    if (op.type === "write") {
      if (current === null) created.add(abs);
      staged.set(abs, op.content);
    } else if (op.type === "replace") {
      if (current === null)
        throw new WorkspaceError("not_found", `op ${i}: file not found: ${op.path}`);
      const first = current.indexOf(op.oldText);
      if (first === -1) {
        throw new WorkspaceError(
          "patch_conflict",
          `op ${i}: oldText not found in ${op.path}. Re-read the file and retry.`,
        );
      }
      if (current.indexOf(op.oldText, first + 1) !== -1) {
        throw new WorkspaceError(
          "patch_conflict",
          `op ${i}: oldText matches more than once in ${op.path}. Include more surrounding context.`,
        );
      }
      staged.set(
        abs,
        current.slice(0, first) + op.newText + current.slice(first + op.oldText.length),
      );
    } else {
      if (current === null)
        throw new WorkspaceError("not_found", `op ${i}: file not found: ${op.path}`);
      staged.set(abs, null);
    }
  }

  return [...staged.entries()].map(([abs, content]) => ({
    abs,
    rel: relativeToRoot(root, abs),
    action: content === null ? ("delete" as const) : ("write" as const),
    ...(content === null ? {} : { content }),
    created: created.has(abs),
  }));
}

export function sliceLines(
  text: string,
  start?: number,
  end?: number,
): { text: string; totalLines: number } {
  const lines = text.split("\n");
  const from = Math.max(1, start ?? 1);
  const to = Math.min(lines.length, end ?? lines.length);
  const body = lines
    .slice(from - 1, to)
    .map((l, i) => `${from + i}\t${l}`)
    .join("\n");
  return { text: body, totalLines: lines.length };
}
