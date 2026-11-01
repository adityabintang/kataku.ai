import { sql } from "./db";

export type SkillRow = {
  id: string;
  name: string;
  description: string;
  instructions: string;
  use_count: number;
  last_used_at: string | Date | null;
  enabled?: boolean;
  source?: string;
  created_at: string | Date;
};

export type Skill = {
  id: string;
  name: string;
  description: string;
  instructions: string;
  useCount: number;
  lastUsedAt: string | null;
  enabled: boolean;
  source: string;
  createdAt: string;
};

export const mapSkill = (r: SkillRow): Skill => ({
  id: r.id,
  name: r.name,
  description: r.description ?? "",
  instructions: r.instructions,
  useCount: r.use_count ?? 0,
  lastUsedAt: r.last_used_at ? new Date(r.last_used_at as any).toISOString() : null,
  enabled: r.enabled !== false,
  source: r.source ?? "user",
  createdAt: new Date(r.created_at as any).toISOString(),
});

export async function listAgentSkills(agentId: string): Promise<SkillRow[]> {
  return sql<SkillRow[]>`
    SELECT s.* FROM skills s
    JOIN agent_skills a ON a.skill_id=s.id
    WHERE a.agent_id=${agentId}
    ORDER BY s.name ASC`;
}

export async function listEnabledAgentSkills(agentId: string): Promise<SkillRow[]> {
  const skills = await listAgentSkills(agentId);
  return skills.filter((skill) => skill.enabled !== false);
}

export async function recordSkillUse(skillIds: string[]) {
  if (skillIds.length === 0) return;
  await sql`
    UPDATE skills SET use_count = use_count + 1, last_used_at = now()
    WHERE id = ANY(${skillIds}::uuid[])`;
}

const EXPLICIT_SKILL_PATTERN = /(?:^|\s)\/skill\s+([a-z0-9-]+)\b/i;

export function extractExplicitSkillName(message: string): string | null {
  const match = message.trim().match(EXPLICIT_SKILL_PATTERN);
  return match?.[1]?.toLowerCase() ?? null;
}

export function matchSkillsForMessage(skills: SkillRow[], userMessage: string): SkillRow[] {
  const message = userMessage.trim();
  if (!message || skills.length === 0) return [];

  const explicitName = extractExplicitSkillName(message);
  const matched: SkillRow[] = [];
  for (const skill of skills) {
    if (explicitName) {
      if (skill.name === explicitName) matched.push(skill);
      continue;
    }
    if (messageMatchesSkill(message, skill)) matched.push(skill);
  }
  return matched;
}

function messageMatchesSkill(message: string, skill: SkillRow): boolean {
  const normalized = message.toLowerCase();
  if (containsWord(normalized, skill.name)) return true;
  const keywords = extractKeywords(`${skill.description} ${skill.name}`);
  return keywords.some(
    (keyword) => containsWord(normalized, keyword) || containsWord(normalized, singularize(keyword)),
  );
}

function singularize(word: string): string {
  return word.length > 4 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word;
}

const STOP_WORDS = new Set([
  "yang",
  "untuk",
  "dengan",
  "pada",
  "dari",
  "ke",
  "dan",
  "atau",
  "saat",
  "ketika",
  "membuat",
  "menggunakan",
  "digunakan",
  "the",
  "and",
  "for",
  "with",
  "when",
  "use",
  "user",
  "asks",
  "about",
  "this",
  "that",
  "from",
  "into",
  "are",
  "is",
  "in",
  "on",
  "of",
  "by",
  "as",
  "at",
  "it",
  "be",
  "do",
  "does",
  "help",
  "helps",
  "using",
  "used",
]);

function extractKeywords(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9-]+/)
    .map((word) => word.trim())
    .filter((word) => word.length >= 4 && !STOP_WORDS.has(word));
}

function containsWord(haystack: string, word: string): boolean {
  const pattern = new RegExp(`(?:^|[^a-z0-9-])${escapeRegExp(word)}(?:[^a-z0-9-]|$)`);
  return pattern.test(haystack);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function composeSkillsCatalog(skills: SkillRow[]): string {
  if (skills.length === 0) return "";
  const lines = [
    "# Skills yang tersedia",
    "Skill adalah instruksi alur kerja, bukan tool yang dipanggil. Ikuti instruksi skill saat permintaan pengguna cocok.",
    "Panggil skill secara eksplisit dengan /skill <nama> bila pengguna menyebut nama skill.",
    "",
    ...skills.map(
      (s) =>
        `- **${s.name}**: ${s.description || s.instructions.slice(0, 120)} (pemakaian: /skill ${s.name})`,
    ),
  ];
  return lines.join("\n");
}

export function composeMatchedSkillsPrompt(
  skills: SkillRow[],
  options: { explicitInvocation?: boolean } = {},
): string {
  if (skills.length === 0) return "";
  const explicit = options.explicitInvocation ?? false;
  const sections = skills.map((skill) => {
    const header = `# Skill aktif: ${skill.name}`;
    const description = skill.description.trim();
    const body = explicit ? skill.instructions.trim() : "";
    const loading = explicit
      ? "Ikuti instruksi lengkap di bawah ini untuk tugas tersebut."
      : `Instruksi lengkap belum dimuat. Untuk memuatnya, minta pengguna memakai /skill ${skill.name}, atau ikuti deskripsi ini bila sudah cukup.`;
    return [header, description, loading, body].filter(Boolean).join("\n");
  });
  return ["# Skills yang aktif untuk pesan ini", ...sections].join("\n\n");
}
