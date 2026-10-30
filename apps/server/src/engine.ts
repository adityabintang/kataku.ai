import { codingAvailable, getCodingRuntime } from "./coding/runtime";
import { describeApproval } from "./coding/tools";
import { decryptSecret } from "./crypto";
import { sql } from "./db";
import { computerUse, programmaticToolCalling, webSearch } from "./default-tools";
import { type LLMMessage, registry, type ToolDef } from "./llm";
import { addMemory, listMemoryForPrompt } from "./memory";
import { SHELL_APPROVAL_TTL_MS, shellCwd, validateShellCommand } from "./shell-tool";

export type ChannelRole = "owner" | "member";
const running = new Map<string, AbortController>();
export const runKey = (agentId: string, userId: string) => `${agentId}:${userId}`;
export function stopRun(agentId: string, userId: string) {
  running.get(runKey(agentId, userId))?.abort();
}
export function isRunning(agentId: string, userId: string) {
  return running.has(runKey(agentId, userId));
}

const builtinTools: ToolDef[] = [
  {
    name: "remember",
    description: "Save an important fact to this agent's memory for this user",
    parameters: {
      type: "object",
      properties: { content: { type: "string" } },
      required: ["content"],
    },
  },
  {
    name: "schedule_task",
    description: "Create a scheduled proactive task/reminder (ISO datetime)",
    parameters: {
      type: "object",
      properties: { schedule: { type: "string" }, prompt: { type: "string" } },
      required: ["schedule", "prompt"],
    },
  },
  {
    name: "web_search",
    description:
      "Search the public web for current information. Always use this when the user asks about recent facts, news, prices, or anything outside this conversation.",
    parameters: {
      type: "object",
      properties: { query: { type: "string" } },
      required: ["query"],
    },
  },
  {
    name: "computer_use",
    description:
      "Open and read a public http/https web page. Only action open_url is available. No clicking, forms, login, or private/local addresses.",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["open_url"] },
        url: { type: "string" },
      },
      required: ["url"],
    },
  },
  {
    name: "programmatic_tool_calling",
    description:
      "Reserved for running code against tool results. Code execution is not available yet; calling this returns an explanation instead of executing.",
    parameters: {
      type: "object",
      properties: {
        code: { type: "string" },
        language: { type: "string" },
      },
      required: ["code"],
    },
  },
  {
    name: "run_shell_command",
    description:
      "Propose one read-only shell command in the server working directory. Execution always needs human approval first; it never writes, deletes, installs, chains commands, or opens the network. Allowed starts: dir, ls, type, cat, findstr, where, whoami, hostname, echo, pwd, git status, git log, git diff, git show, git branch, or a runtime version check.",
    parameters: {
      type: "object",
      properties: { command: { type: "string" } },
      required: ["command"],
    },
  },
];

async function getApiKey(orgId: string, agentId: string, provider: string) {
  const rows = await sql<
    any[]
  >`SELECT encrypted_key FROM llm_credentials WHERE organization_id=${orgId} AND provider=${provider} AND (agent_id=${agentId} OR agent_id IS NULL) ORDER BY agent_id NULLS LAST LIMIT 1`;
  if (!rows[0]) return null;
  return decryptSecret(rows[0].encrypted_key);
}

async function runTool(
  name: string,
  args: any,
  ctx: { orgId: string; agentId: string; userId: string; conversationId: string },
): Promise<string> {
  if (name === "remember") {
    const content = String(args.content ?? "").trim();
    if (!content) return "Nothing to save: content is empty.";
    await addMemory(
      { organizationId: ctx.orgId, agentId: ctx.agentId, userId: ctx.userId },
      content,
    );
    return "Saved to memory.";
  }
  if (name === "schedule_task") {
    const at = new Date(String(args.schedule));
    await sql`INSERT INTO scheduled_tasks (organization_id, agent_id, user_id, schedule, prompt, next_run_at) VALUES (${ctx.orgId},${ctx.agentId},${ctx.userId},${String(args.schedule)},${String(args.prompt ?? "")},${Number.isNaN(at.getTime()) ? null : at.toISOString()})`;
    return "Scheduled.";
  }
  if (name === "web_search")
    return webSearch(args).catch(
      () => "Pencarian web gagal: layanan pencarian tidak terjangkau. Coba lagi nanti.",
    );
  if (name === "computer_use")
    return computerUse(args).catch(
      () => "computer_use gagal: halaman tidak terjangkau atau melewati batas waktu.",
    );
  if (name === "programmatic_tool_calling") return programmaticToolCalling();
  if (name === "run_shell_command") {
    const check = validateShellCommand(args?.command);
    if (!check.ok) return check.error;
    const validatedCommand: string = check.command;
    const expiresAt = new Date(Date.now() + SHELL_APPROVAL_TTL_MS).toISOString();
    await sql`INSERT INTO shell_approvals (organization_id, agent_id, conversation_id, user_id, command, cwd, status, expires_at) VALUES (${ctx.orgId},${ctx.agentId},${ctx.conversationId},${ctx.userId},${validatedCommand},${shellCwd()},'pending',${expiresAt})`;
    return `Perintah menunggu persetujuan pengguna di dashboard: \`${validatedCommand}\`. Perintah ini belum dijalankan. Katakan kepada pengguna bahwa perintah menunggu persetujuan mereka di dashboard, lalu hasil tampil di percakapan setelah disetujui atau ditolak.`;
  }
  return `Tool ${name} belum tersedia.`;
}

export async function handleSlashCommand(input: {
  command: string;
  agent: any;
  userId: string;
  orgId: string;
  source: "dashboard" | "telegram";
  channelRole: ChannelRole;
  conversationId?: string;
  channelId?: string;
}): Promise<{ handled: boolean; text?: string; newConversation?: boolean }> {
  const cmd = input.command.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
  const ownerOnly = ["/sethome"];
  // Single permission gate for all commands including skill commands (PRD Â§9)
  if (input.source === "telegram" && input.channelRole !== "owner" && ownerOnly.includes(cmd)) {
    return { handled: true, text: "Command ini hanya untuk Owner channel." };
  }
  if (cmd === "/new" || cmd === "/reset")
    return { handled: true, text: "Percakapan baru dimulai.", newConversation: true };
  if (cmd === "/stop") {
    stopRun(input.agent.id, input.userId);
    return { handled: true, text: "Pekerjaan dihentikan." };
  }
  if (cmd === "/help")
    return {
      handled: true,
      text: "Perintah: /new /stop /status /help /retry /skills /sethome /whoami /<nama-skill>",
    };
  if (cmd === "/status")
    return {
      handled: true,
      text: `Agent: ${input.agent.name}\nModel: ${input.agent.model_config?.providerName || input.agent.model_config?.provider || "custom"}/${input.agent.model_config?.model ?? ""}\nSource: ${input.source}`,
    };
  if (cmd === "/whoami")
    return {
      handled: true,
      text:
        input.source === "telegram"
          ? `Channel role: ${input.channelRole}`
          : "Dashboard user (agent owner context)",
    };
  if (cmd === "/skills") {
    const skills = await sql<
      any[]
    >`SELECT s.name FROM skills s JOIN agent_skills a ON a.skill_id=s.id WHERE a.agent_id=${input.agent.id}`;
    return {
      handled: true,
      text: skills.length
        ? `Skills: ${skills.map((s) => "/" + s.name).join(", ")}`
        : "Belum ada skill terpasang.",
    };
  }
  if (cmd === "/sethome") {
    if (!input.channelId)
      return { handled: true, text: "Home hanya bisa ditetapkan dari channel." };
    await sql`UPDATE channels SET is_home=false WHERE agent_id=${input.agent.id}`;
    await sql`UPDATE channels SET is_home=true WHERE id=${input.channelId}`;
    return { handled: true, text: "Channel ini ditetapkan sebagai home." };
  }
  if (cmd.startsWith("/")) {
    const name = cmd.slice(1);
    const skills = await sql<
      any[]
    >`SELECT s.* FROM skills s JOIN agent_skills a ON a.skill_id=s.id WHERE a.agent_id=${input.agent.id} AND lower(s.name)=${name}`;
    if (skills[0]) return { handled: false, text: skills[0].instructions };
  }
  return { handled: false };
}

export async function chatWithAgent(opts: {
  orgId: string;
  userId: string;
  agent: any;
  content: string;
  source: "dashboard" | "telegram";
  channelRole?: ChannelRole;
  channelId?: string;
  forceNew?: boolean;
}) {
  const { orgId, userId, agent } = opts;
  const channelRole: ChannelRole = opts.channelRole ?? "owner";
  let conversation: any;
  if (!opts.forceNew) {
    const rows = await sql<
      any[]
    >`SELECT * FROM conversations WHERE agent_id=${agent.id} AND user_id=${userId} AND status='active' ORDER BY updated_at DESC LIMIT 1`;
    conversation = rows[0];
  }
  if (!conversation) {
    if (!opts.forceNew) {
      // archive previous active handled by /new path below; create fresh if none
    }
    const created = await sql<
      any[]
    >`INSERT INTO conversations (organization_id, agent_id, user_id, title) VALUES (${orgId},${agent.id},${userId},${opts.content.slice(0, 60)}) RETURNING *`;
    conversation = created[0];
  }

  const slash = await handleSlashCommand({
    command: opts.content,
    agent,
    userId,
    orgId,
    source: opts.source,
    channelRole,
    conversationId: conversation.id,
    channelId: opts.channelId,
  });
  if (slash.newConversation) {
    await sql`UPDATE conversations SET status='archived' WHERE agent_id=${agent.id} AND user_id=${userId} AND status='active'`;
    const created = await sql<
      any[]
    >`INSERT INTO conversations (organization_id, agent_id, user_id, title) VALUES (${orgId},${agent.id},${userId},${"New conversation"}) RETURNING *`;
    conversation = created[0];
    const msg = await insertMessage(conversation.id, "assistant", slash.text!, opts.source);
    return { conversation, message: msg, toolEvents: [] as { name: string; status: string }[] };
  }
  if (slash.handled) {
    await insertMessage(conversation.id, "user", opts.content, opts.source);
    const m = await insertMessage(conversation.id, "assistant", slash.text!, opts.source);
    return { conversation, message: m, toolEvents: [] as { name: string; status: string }[] };
  }

  const skillInstruction = slash.text; // from /<skill> fallthrough
  await insertMessage(conversation.id, "user", opts.content, opts.source);

  const apiKey = await getApiKey(orgId, agent.id, agent.model_config?.provider ?? "custom");
  if (!apiKey) {
    const m = await insertMessage(
      conversation.id,
      "assistant",
      "Kunci API provider belum dipasang. Tambahkan di Pengaturan agent, bagian Provider model custom.",
      opts.source,
    );
    return { conversation, message: m, toolEvents: [] as { name: string; status: string }[] };
  }

  const history = await sql<
    any[]
  >`SELECT role, content FROM messages WHERE conversation_id=${conversation.id} ORDER BY created_at DESC LIMIT 30`;
  history.reverse();
  const memories = await listMemoryForPrompt({ agentId: agent.id, userId });
  const skills = await sql<
    any[]
  >`SELECT s.name, s.instructions FROM skills s JOIN agent_skills a ON a.skill_id=s.id WHERE a.agent_id=${agent.id}`;
  const system = [
    agent.system_prompt,
    "Jawab dengan bahasa yang sama dengan pesan pengguna. Mulai dari hasil atau kesimpulan utama, lalu beri rinciannya sebagai daftar bila ada beberapa poin. Tutup dengan satu pertanyaan lanjutan yang jelas hanya bila memang berguna. Jangan mengarang angka, tanggal, atau isi dokumen yang tidak kamu lihat.",
    memories.length ? `Memory:\n${memories.map((m) => "- " + m.content).join("\n")}` : "",
    skills.map((s: any) => `Skill ${s.name}: ${s.instructions}`).join("\n"),
    skillInstruction ? `Active skill instruction: ${skillInstruction}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
  const messages: LLMMessage[] = [
    { role: "system", content: system },
    ...history.map((h: any) => ({ role: h.role, content: h.content })),
  ];

  const provider = registry.get(agent.model_config?.provider ?? "custom");
  const baseUrl = agent.model_config?.baseUrl as string | undefined;
  const controller = new AbortController();
  running.set(runKey(agent.id, userId), controller);
  const toolEvents: { name: string; status: string }[] = [];
  const coding =
    agent.model_config?.codingTools === true && codingAvailable() ? getCodingRuntime() : null;
  const activeTools: ToolDef[] = coding ? [...builtinTools, ...coding.tools] : builtinTools;
  const maxRounds = coding ? 25 : 5;
  const toolCtx = { orgId, agentId: agent.id, userId, conversationId: conversation.id };
  try {
    let result = await provider.chat(
      messages,
      activeTools,
      apiKey,
      agent.model_config?.model ?? "",
      baseUrl,
    );
    let guard = 0;
    while (result.toolCalls.length && guard++ < maxRounds) {
      messages.push({
        role: "assistant",
        content: result.content || "",
        toolCalls: result.toolCalls,
      });
      for (const tc of result.toolCalls) {
        toolEvents.push({ name: tc.name, status: "running" });
        let out: string = coding?.isCodingTool(tc.name)
          ? await coding.run(tc.name, tc.arguments, toolCtx, controller.signal)
          : await runTool(tc.name, tc.arguments, toolCtx).catch(
              () => `Tool ${tc.name} gagal dijalankan.`,
            );
        if (coding?.isCodingTool(tc.name)) {
          try {
            const parsed = JSON.parse(out);
            if (parsed.error?.code === "approval_required") {
              const approval = await sql<any[]>`
                INSERT INTO shell_approvals
                  (organization_id, agent_id, conversation_id, user_id, command, cwd, kind, tool_name, tool_args, workspace_id, status, expires_at)
                VALUES
                  (${orgId}, ${agent.id}, ${conversation.id}, ${userId}, ${describeApproval(tc.name, tc.arguments)}, ${"."}, 'coding', ${tc.name}, ${sql.json(JSON.parse(JSON.stringify(tc.arguments)))}, ${parsed.data?.workspaceId ?? null}, 'pending', now() + interval '30 minutes')
                RETURNING id`;
              out = JSON.stringify({
                ok: false,
                error: {
                  code: "approval_required",
                  message: `${parsed.error.message} Approval ID: ${approval[0].id}`,
                },
              });
            }
          } catch {
            // The coding runtime always returns JSON. Preserve its output if parsing fails.
          }
        }
        let eventStatus = "done";
        try {
          if (JSON.parse(out).error?.code === "approval_required")
            eventStatus = "approval_required";
        } catch {
          // Keep the completed status when a provider tool returns non-JSON text.
        }
        toolEvents.push({ name: tc.name, status: eventStatus });
        messages.push({ role: "tool", content: out, toolCallId: tc.id, name: tc.name });
      }
      if (controller.signal.aborted) break;
      result = await provider.chat(
        messages,
        activeTools,
        apiKey,
        agent.model_config?.model ?? "",
        baseUrl,
      );
    }
    const text = controller.signal.aborted
      ? "Dihentikan."
      : result.content ||
        "Belum ada jawaban dari model. Coba kirim lagi, atau periksa model di pengaturan agent.";
    const m = await insertMessage(conversation.id, "assistant", text, opts.source);
    await sql`UPDATE conversations SET updated_at=now() WHERE id=${conversation.id}`;
    return { conversation, message: m, toolEvents };
  } finally {
    running.delete(runKey(agent.id, userId));
  }
}

async function insertMessage(
  conversationId: string,
  role: string,
  content: string,
  source: string,
) {
  const r = await sql<
    any[]
  >`INSERT INTO messages (conversation_id, role, content, source) VALUES (${conversationId},${role},${content},${source}) RETURNING *`;
  return mapMessage(r[0]);
}
export const mapMessage = (r: any) => ({
  id: r.id,
  conversationId: r.conversation_id,
  role: r.role,
  content: r.content,
  source: r.source,
  toolName: r.tool_name ?? null,
  createdAt: r.created_at,
});
export const mapAgent = (r: any) => ({
  id: r.id,
  organizationId: r.organization_id,
  ownerUserId: r.owner_user_id,
  name: r.name,
  avatar: r.avatar,
  systemPrompt: r.system_prompt,
  modelConfig: r.model_config,
  createdAt: r.created_at,
});
