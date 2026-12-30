import { openArtifactRevision } from "../artifacts";
import { withTenant } from "../db";
import { canonicalArguments } from "./decisions";
import type { ToolCall } from "../llm";
import type { OperationReceipt, ReconciledOperation } from "./operation-context";
import { findProject, readSource, type ProjectScope } from "../coding/projects";
import { publishSourceArtifacts } from "../artifact-tools";
import { reconcileMigrationStage } from "../coding/project-migration-state";

/** Only an operation-bound transactional receipt authorizes reconstructing a lost result. */
export async function reconcileToolEffects(
  scope: ProjectScope,
  call: ToolCall,
  receipts: OperationReceipt[],
): Promise<ReconciledOperation | null> {
  const stages = receipts.filter((receipt) => receipt.kind === "project-migration-stage");
  if (call.name === "apply_patch" && stages.length === 1)
    return reconcileMigrationStage(scope, stages[0]!);
  const proposals = receipts.filter((receipt) => receipt.kind === "approval-proposal");
  if (proposals.length === 1) {
    const receipt = proposals[0]!;
    const [approval] = await withTenant(
      scope.orgId,
      scope.userId,
      (
        db,
      ) => db`SELECT tool_name,tool_args,workspace_id,status,cwd,command,expires_at>clock_timestamp() AS valid
      FROM shell_approvals WHERE id=${receipt.resourceId} AND organization_id=${scope.orgId} AND user_id=${scope.userId} AND conversation_id=${scope.conversationId}`,
    );
    if (
      !approval ||
      approval.status !== "pending" ||
      !approval.valid ||
      approval.tool_name !== call.name ||
      canonicalArguments(approval.tool_args) !== canonicalArguments(call.arguments) ||
      approval.workspace_id !== receipt.data.workspaceId ||
      (receipt.data.cwd !== undefined &&
        (approval.cwd !== receipt.data.cwd || approval.command !== receipt.data.command)) ||
      typeof receipt.data.output !== "string"
    )
      return null;
    return {
      output: receipt.data.output,
      recoveryState: approval.workspace_id ? { workspaceId: approval.workspace_id } : undefined,
    };
  }
  if (call.name === "save_document" || call.name === "save_output_file") {
    const artifacts = receipts.filter((receipt) => receipt.kind === "artifact");
    if (artifacts.length !== 1) return null;
    const receipt = artifacts[0]!;
    const artifact = await openArtifactRevision(scope, receipt.resourceId);
    if (
      artifact.artifactId !== receipt.data.artifactId ||
      artifact.revisionId !== receipt.data.revisionId
    )
      return null;
    const { content: _content, sourceKey: _sourceKey, ...result } = artifact;
    return {
      output: JSON.stringify({ ok: true, data: result }),
      recoveryState: {
        outputRevisionIds: [artifact.revisionId],
        documentBases: [artifact.revisionId],
      },
    };
  }
  const kind =
    call.name === "start_project"
      ? "project-create"
      : call.name === "apply_patch"
        ? "project-patch"
        : undefined;
  const receipt = kind ? receipts.find((item) => item.kind === kind) : undefined;
  if (receipt) {
    const project = await findProject(scope);
    if (
      !project ||
      project.id !== receipt.data.projectId ||
      project.revision !== receipt.data.revision
    )
      return null;
    const source = await readSource(project);
    const changes = Array.isArray(receipt.data.changes)
      ? (receipt.data.changes as { path: string; action: string }[])
      : [];
    const paths =
      kind === "project-create" ? Object.keys(source) : changes.map((change) => change.path);
    const outputs = new Map<string, string>();
    // Repair derived artifacts by source identity/content; the committed project mutation is never repeated.
    await publishSourceArtifacts(
      scope,
      `project:${project.id}`,
      paths.map((path) => ({ path, before: null, after: source[path] ?? null })),
      outputs,
    );
    return {
      output: JSON.stringify({
        ok: true,
        data:
          kind === "project-create"
            ? { projectId: project.id, stack: project.stack, files: Object.keys(source) }
            : { revision: project.revision, changes },
      }),
      recoveryState: {
        projectId: project.id,
        outputRevisionIds: [...outputs.values()],
        documentBases: [...outputs.values()],
      },
    };
  }
  return null;
}
