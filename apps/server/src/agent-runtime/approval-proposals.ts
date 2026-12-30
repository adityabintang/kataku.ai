import type { ToolCall } from "../llm";
import { withTenant } from "../db";
import { describeApproval } from "../coding/tools";
import type { describeChanges } from "../coding/changes";
import { assertOperationOwnership, recordOperationReceipt } from "./operation-context";
import { SHELL_APPROVAL_TTL_MS, shellCwd, validateShellCommand } from "../shell-tool";

/** Proposal, review diff and recovery receipt commit together; this never applies the operation. */
export async function createCodingApprovalProposal(input: {
  orgId: string;
  userId: string;
  conversationId: string;
  agentId: string;
  runId: string | null;
  call: ToolCall;
  workspaceId: string | null;
  message: string;
  proposal?: ReturnType<typeof describeChanges>;
}) {
  return withTenant(input.orgId, input.userId, async (db) => {
    await assertOperationOwnership(db, input);
    const [approval] = await db`INSERT INTO shell_approvals
      (organization_id,agent_id,conversation_id,user_id,command,cwd,kind,tool_name,tool_args,workspace_id,status,expires_at,run_id,tool_call_id,base_version)
      VALUES(${input.orgId},${input.agentId},${input.conversationId},${input.userId},${describeApproval(input.call.name, input.call.arguments)},'.','coding',${input.call.name},${db.json(JSON.parse(JSON.stringify(input.call.arguments)))},${input.workspaceId},'pending',now()+interval '30 minutes',${input.runId},${input.call.id},${input.proposal?.version ?? null})
      RETURNING id`;
    if (input.proposal?.changes.length) {
      await db`INSERT INTO coding_file_changes(conversation_id,organization_id,user_id,run_id,approval_id,stage,changes)
        VALUES(${input.conversationId},${input.orgId},${input.userId},${input.runId},${approval.id},'proposed',${db.json(input.proposal.changes)})`;
    }
    const output = JSON.stringify({
      ok: false,
      error: { code: "approval_required", message: `${input.message} Approval ID: ${approval.id}` },
    });
    await recordOperationReceipt(db, input, {
      kind: "approval-proposal",
      resourceId: approval.id,
      data: { output, workspaceId: input.workspaceId },
    });
    return { id: approval.id as string, output };
  });
}

/** The SDK interruption prepares a server-side review record, never a shell process. */
export async function createShellApprovalProposal(input: {
  orgId: string;
  userId: string;
  conversationId: string;
  agentId: string;
  runId: string;
  call: ToolCall;
}) {
  const validated = validateShellCommand(input.call.arguments.command);
  if (!validated.ok)
    return JSON.stringify({
      ok: false,
      error: { code: "command_denied", message: validated.error },
    });
  const cwd = shellCwd();
  return withTenant(input.orgId, input.userId, async (db) => {
    await assertOperationOwnership(db, input);
    const [approval] = await db`INSERT INTO shell_approvals
      (organization_id,agent_id,conversation_id,user_id,command,cwd,kind,tool_name,tool_args,workspace_id,status,expires_at,run_id,tool_call_id)
      VALUES(${input.orgId},${input.agentId},${input.conversationId},${input.userId},${validated.command},${cwd},'shell','run_shell_command',
        ${db.json(JSON.parse(JSON.stringify(input.call.arguments)))},NULL,'pending',clock_timestamp()+${SHELL_APPROVAL_TTL_MS} * interval '1 millisecond',${input.runId},${input.call.id})
      RETURNING id`;
    const output = JSON.stringify({
      ok: false,
      error: {
        code: "approval_required",
        message: `Perintah belum dijalankan dan menunggu persetujuan. Approval ID: ${approval.id}`,
      },
    });
    await recordOperationReceipt(db, input, {
      kind: "approval-proposal",
      resourceId: approval.id,
      data: { output, workspaceId: null, cwd, command: validated.command },
    });
    return output;
  });
}
