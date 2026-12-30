import type { sql } from "../db";

/** Legacy coding approvals and SDK shell approvals bound to an owning run.
 * Historical unbound shell rows keep their existing endpoint behavior. */
export function managedApproval(db: typeof sql, alias: "a" | "unqualified" = "unqualified") {
  return alias === "a"
    ? db`(a.kind='coding' OR (a.kind='shell' AND a.tool_name='run_shell_command' AND a.run_id IS NOT NULL))`
    : db`(kind='coding' OR (kind='shell' AND tool_name='run_shell_command' AND run_id IS NOT NULL))`;
}

export function isManagedApproval(approval: {
  kind?: string;
  tool_name?: string;
  run_id?: string | null;
}) {
  return (
    approval.kind === "coding" ||
    (approval.kind === "shell" &&
      approval.tool_name === "run_shell_command" &&
      Boolean(approval.run_id))
  );
}
