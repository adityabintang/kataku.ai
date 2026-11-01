import { codingAvailable, getCodingRuntime } from "./coding/runtime";
import { type CodingRunEvent, runCodingAgentLoop } from "./coding/agent-run";
import type { CodingToolRuntime } from "./coding/tools";
import { describeApproval } from "./coding/tools";
import { decryptSecret } from "./crypto";
import { sql } from "./db";
import { computerUse, programmaticToolCalling, webSearch } from "./default-tools";
import { type LLMMessage, registry, type ToolDef } from "./llm";
import { MARKDOWN_ANSWER_INSTRUCTION, normalizeMarkdownAnswer } from "./markdown";
import { addMemory, composeMemorySummary, searchMemory } from "./memory";
import {
  composeMatchedSkillsPrompt,
  composeSkillsCatalog,
  extractExplicitSkillName,
  listEnabledAgentSkills,
  listAgentSkills,
  matchSkillsForMessage,
  recordSkillUse,
} from "./skills";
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
    name: "install_skill",
    description:
      "Install a reusable skill for this agent from the current conversation. Use this when the user explicitly asks you to create or install a skill. The skill is saved enabled and appears immediately in the user's Skills settings.",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "Short kebab-case skill name." },
        description: { type: "string", description: "What this skill is for." },
        instructions: { type: "string", description: "Complete instructions the agent should follow." },
      },
      required: ["name", "description", "instructions"],
    },
  },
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
    name: "search_memory",
    description:
      "Cari catatan memory agent untuk pengguna ini berdasarkan kata kunci. Gunakan saat ringkasan memory terpotong atau pengguna menanyakan fakta lama.",
    parameters: {
      type: "object",
      properties: { query: { type: "string" } },
      required: ["query"],
    },
  },
  {
    name: "delegate_to_agent",
    description:
      "Delegate one focused task to another agent in the same organization. Use only when a specialist agent is a better fit. The child agent receives the task and returns a result; it cannot delegate further.",
    parameters: {
      type: "object",
      properties: {
        agent: { type: "string", description: "Exact name of the specialist agent." },
        task: { type: "string", description: "One self-contained task for the specialist." },
      },
      required: ["agent", "task"],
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
  ctx: {
    orgId: string;
    agentId: string;
    userId: string;
    conversationId: string;
    delegate?: (agentName: string, task: string) => Promise<string>;
  },
): Promise<string> {
  if (name === "install_skill") {
    const skillName = String(args.name ?? "")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 80);
    const description = String(args.description ?? "").trim().slice(0, 500);
    const instructions = String(args.instructions ?? "").trim();
    if (!skillName || !description || !instructions)
      return "Skill tidak dipasang: nama, deskripsi, dan instruksi wajib diisi.";
    const existing = await sql<any[]>`
      SELECT s.id
      FROM skills s
      JOIN agent_skills a ON a.skill_id=s.id
      WHERE a.agent_id=${ctx.agentId} AND lower(s.name)=${skillName}
      LIMIT 1`;
    if (existing[0]) {
      await sql`
        UPDATE skills
        SET description=${description}, instructions=${instructions}, enabled=true, source='conversation'
        WHERE id=${existing[0].id}`;
      return `Skill /${skillName} diperbarui dan diaktifkan. Skill ini sudah tersedia di Pengaturan > Skills.`;
    }
    const created = await sql<any[]>`
      INSERT INTO skills (name, description, instructions, enabled, source)
      VALUES (${skillName}, ${description}, ${instructions}, true, 'conversation')
      RETURNING id`;
    await sql`
      INSERT INTO agent_skills (agent_id, skill_id)
      VALUES (${ctx.agentId}, ${created[0].id})
      ON CONFLICT DO NOTHING`;
    return `Skill /${skillName} berhasil dipasang dan diaktifkan. Skill ini sudah tersedia di Pengaturan > Skills.`;
  }
  if (name === "remember") {
    const content = String(args.content ?? "").trim();
    if (!content) return "Nothing to save: content is empty.";
    await addMemory(
      { organizationId: ctx.orgId, agentId: ctx.agentId, userId: ctx.userId },
      content,
    );
    return "Saved to memory.";
  }
  if (name === "search_memory") {
    const query = String(args.query ?? "").trim();
    if (!query) return "Kata kunci kosong: tidak ada yang dicari.";
    const rows = await searchMemory(
      { organizationId: ctx.orgId, agentId: ctx.agentId, userId: ctx.userId },
      query,
      20,
    );
    if (rows.length === 0) return "Tidak ada catatan memory yang cocok.";
    return rows.map((r) => `- ${r.content}`).join("\n");
  }
  if (name === "delegate_to_agent") {
    const agentName = String(args.agent ?? "").trim();
    const task = String(args.task ?? "").trim();
    if (!agentName || !task) return "Delegasi gagal: nama agent dan tugas wajib diisi.";
    if (!ctx.delegate) return "Delegasi tidak tersedia pada konteks agent ini.";
    return ctx.delegate(agentName, task);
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
  const cmdRest = input.command.trim().slice(cmd.length).trim();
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
      text: "Perintah: /new /stop /status /help /retry /skills /skill <nama> /sethome /whoami /<nama-skill>",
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
    const skills = await listEnabledAgentSkills(input.agent.id);
    return {
      handled: true,
      text: skills.length
        ? skills
            .map((s) => `/${s.name}${s.description ? ` - ${s.description}` : ""}`)
            .join("\n")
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
  if (cmd === "/skill") {
    const name = cmdRest.split(/\s+/)[0]?.toLowerCase() ?? "";
    if (!name) return { handled: true, text: "Pemakaian: /skill <nama-skill>. Ketik /skills untuk daftar." };
    const skills = await sql<
      any[]
    >`SELECT s.* FROM skills s JOIN agent_skills a ON a.skill_id=s.id WHERE a.agent_id=${input.agent.id} AND s.enabled=true AND lower(s.name)=${name}`;
    if (skills[0]) {
      await recordSkillUse([skills[0].id]);
      return { handled: false, text: skills[0].instructions };
    }
    return { handled: true, text: `Skill ${name} tidak ditemukan. Ketik /skills untuk daftar.` };
  }
  if (cmd.startsWith("/")) {
    const name = cmd.slice(1);
    const skills = await sql<
      any[]
    >`SELECT s.* FROM skills s JOIN agent_skills a ON a.skill_id=s.id WHERE a.agent_id=${input.agent.id} AND s.enabled=true AND lower(s.name)=${name}`;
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
    return {
      conversation,
      message: msg,
      toolEvents: [] as { name: string; status: string }[],
      codingRunId: null,
    };
  }
  if (slash.handled) {
    await insertMessage(conversation.id, "user", opts.content, opts.source);
    const m = await insertMessage(conversation.id, "assistant", slash.text!, opts.source);
    return {
      conversation,
      message: m,
      toolEvents: [] as { name: string; status: string }[],
      codingRunId: null,
    };
  }

  const skillInstruction = slash.text; // from /<skill> or /skill <name> fallthrough
  await insertMessage(conversation.id, "user", opts.content, opts.source);

  const apiKey = await getApiKey(orgId, agent.id, agent.model_config?.provider ?? "custom");
  if (!apiKey) {
    const m = await insertMessage(
      conversation.id,
      "assistant",
      "Kunci API provider belum dipasang. Tambahkan di Pengaturan agent, bagian Provider model custom.",
      opts.source,
    );
    return {
      conversation,
      message: m,
      toolEvents: [] as { name: string; status: string }[],
      codingRunId: null,
    };
  }

  const history = await sql<
    any[]
  >`SELECT role, content FROM messages WHERE conversation_id=${conversation.id} ORDER BY created_at DESC LIMIT 30`;
  history.reverse();
  const memorySummary = await composeMemorySummary({ agentId: agent.id, userId });
  const agentSkills = await listEnabledAgentSkills(agent.id);
  const explicitSkillName = extractExplicitSkillName(opts.content);
  const matchedSkills = matchSkillsForMessage(agentSkills, opts.content);
  if (matchedSkills.length > 0) {
    await recordSkillUse(matchedSkills.map((s) => s.id));
  }
  const system = [
    agent.system_prompt,
    "Jawab dengan bahasa yang sama dengan pesan pengguna.",
    MARKDOWN_ANSWER_INSTRUCTION,
    memorySummary,
    composeSkillsCatalog(agentSkills),
    composeMatchedSkillsPrompt(matchedSkills, { explicitInvocation: Boolean(explicitSkillName) }),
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
  let delegationCount = 0;
  const delegate = async (agentName: string, task: string): Promise<string> => {
    if (++delegationCount > 1) {
      return "Delegasi dibatasi satu agent spesialis per giliran.";
    }
    if (task.length > 8000) return "Delegasi gagal: tugas maksimal 8000 karakter.";
    const childRows = await sql<any[]>`
      SELECT * FROM agents
      WHERE organization_id=${orgId} AND lower(name)=lower(${agentName}) AND id <> ${agent.id}
      LIMIT 1`;
    const child = childRows[0];
    if (!child) return `Agent spesialis "${agentName}" tidak ditemukan di organisasi ini.`;
    const childProvider = registry.get(child.model_config?.provider ?? "custom");
    const childApiKey = await getApiKey(
      orgId,
      child.id,
      child.model_config?.provider ?? "custom",
    );
    if (!childApiKey) return `Kunci API untuk agent "${child.name}" belum dipasang.`;
    const childMessages: LLMMessage[] = [
      {
        role: "system",
        content: [
          child.system_prompt,
          "Kamu adalah agent spesialis yang menerima tugas dari agent utama.",
          "Jawab hanya hasil tugas secara langsung dan ringkas.",
          "Jangan mendelegasikan tugas ini ke agent lain.",
        ]
          .filter(Boolean)
          .join("\n\n"),
      },
      { role: "user", content: task },
    ];
    let childResult = await childProvider.chat(
      childMessages,
      builtinTools.filter((tool) => tool.name !== "delegate_to_agent"),
      childApiKey,
      child.model_config?.model ?? "",
      child.model_config?.baseUrl as string | undefined,
    );
    let rounds = 0;
    while (childResult.toolCalls.length && rounds++ < 2) {
      childMessages.push({
        role: "assistant",
        content: childResult.content || "",
        toolCalls: childResult.toolCalls,
      });
      for (const call of childResult.toolCalls) {
        const output = await runTool(call.name, call.arguments, {
          orgId,
          agentId: child.id,
          userId,
          conversationId: conversation.id,
        });
        childMessages.push({ role: "tool", content: output, toolCallId: call.id, name: call.name });
      }
      childResult = await childProvider.chat(
        childMessages,
        builtinTools.filter((tool) => tool.name !== "delegate_to_agent"),
        childApiKey,
        child.model_config?.model ?? "",
        child.model_config?.baseUrl as string | undefined,
      );
    }
    return `[Hasil dari ${child.name}]\n${childResult.content || "Agent spesialis tidak mengembalikan hasil."}`;
  };
  const delegatedToolCtx = { ...toolCtx, delegate };
  let codingRunId: string | null = null;
  let codingWorkspaceId: string | null = null;
  const codingEvents: CodingRunEvent[] = [];
  try {
    if (coding) {
      const run = await sql<any[]>`
        INSERT INTO coding_runs
          (organization_id, agent_id, conversation_id, user_id, status)
        VALUES
          (${orgId}, ${agent.id}, ${conversation.id}, ${userId}, 'running')
        RETURNING id`;
      codingRunId = run[0]?.id ?? null;
    }

    let lastEventPersist = 0;
    const persistCodingEvents = async (force = false) => {
      if (!codingRunId) return;
      const now = Date.now();
      if (!force && now - lastEventPersist < 400) return;
      lastEventPersist = now;
      await sql`
        UPDATE coding_runs
        SET events=${sql.json(JSON.parse(JSON.stringify(codingEvents)))},
            updated_at=now()
        WHERE id=${codingRunId}`.catch(() => undefined);
    };

    const executeCodingTool = async (tc: import("./llm").ToolCall): Promise<string> => {
      if (!coding!.isCodingTool(tc.name)) {
        return runTool(tc.name, tc.arguments, delegatedToolCtx);
      }
      let out = await coding!.run(tc.name, tc.arguments, toolCtx, controller.signal);
      try {
        const parsed = JSON.parse(out);
        if (typeof parsed.data?.workspaceId === "string") codingWorkspaceId = parsed.data.workspaceId;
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
        // Preserve the runtime output when it is not JSON.
      }
      return out;
    };

    if (coding) {
      const loop = await runCodingAgentLoop({
        messages,
        tools: activeTools,
        provider,
        apiKey,
        model: agent.model_config?.model ?? "",
        baseUrl,
        maxRounds,
        signal: controller.signal,
        runTool: executeCodingTool,
        onEvent: (event) => {
          codingEvents.push(event);
          void persistCodingEvents(event.type === "tool_finished");
        },
      });
      const m = await insertMessage(conversation.id, "assistant", loop.content, opts.source);
      if (codingRunId) {
        await sql`UPDATE coding_runs SET assistant_message_id=${m.id} WHERE id=${codingRunId}`.catch(
          () => undefined,
        );
      }
      await sql`
        UPDATE coding_runs
        SET status=${loop.status},
            rounds=${loop.rounds},
            workspace_id=${codingWorkspaceId},
            events=${sql.json(JSON.parse(JSON.stringify(codingEvents)))},
            error=${loop.error ?? null},
            updated_at=now(),
            completed_at=now()
        WHERE id=${codingRunId}`;
      await sql`UPDATE conversations SET updated_at=now() WHERE id=${conversation.id}`;
      return { conversation, message: m, toolEvents: loop.toolEvents, codingRunId };
    }

    const legacyCoding = coding as CodingToolRuntime | null;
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
        let out: string = legacyCoding?.isCodingTool(tc.name)
          ? await legacyCoding.run(tc.name, tc.arguments, toolCtx, controller.signal)
          : await runTool(tc.name, tc.arguments, delegatedToolCtx).catch(
              () => `Tool ${tc.name} gagal dijalankan.`,
            );
        if (legacyCoding?.isCodingTool(tc.name)) {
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
    return { conversation, message: m, toolEvents, codingRunId };
  } catch (error) {
    if (codingRunId) {
      await sql`
        UPDATE coding_runs
        SET status='failed',
            events=${sql.json(JSON.parse(JSON.stringify(codingEvents)))},
            error=${error instanceof Error ? error.message : String(error)},
            updated_at=now(),
            completed_at=now()
        WHERE id=${codingRunId}`;
    }
    throw error;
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
  const storedContent = role === "assistant" ? normalizeMarkdownAnswer(content) : content;
  const r = await sql<
    any[]
  >`INSERT INTO messages (conversation_id, role, content, source) VALUES (${conversationId},${role},${storedContent},${source}) RETURNING *`;
  return mapMessage(r[0]);
}
export const mapMessage = (r: any) => ({
  id: r.id,
  conversationId: r.conversation_id,
  role: r.role,
  content: r.role === "assistant" ? normalizeMarkdownAnswer(String(r.content ?? "")) : r.content,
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
