/** How a stored user message splits into skill, typed text and attachment blocks. */
export const FENCE = "````";
export const ATTACHMENT_RE = new RegExp(
  `\\n\\n\\[lampiran: ([^\\]\\n]+)\\]\\n${FENCE}\\n[\\s\\S]*?\\n${FENCE}`,
  "g",
);

/** Memisahkan pesan pengguna dari server menjadi skill, teks, dan nama lampiran. */
export function parseUserMessage(content: string, skillNames: string[]) {
  const attachments: string[] = [];
  let rest = content.replace(ATTACHMENT_RE, (_match, name: string) => {
    attachments.push(name);
    return "";
  });
  let skill: string | null = null;
  const explicit = rest.match(/^\/skill\s+([\w-]+)\s*/i);
  const direct = rest.match(/^\/([\w-]+)\s*/);
  const match = explicit ?? (direct && skillNames.includes(direct[1]!.toLowerCase()) ? direct : null);
  if (match && (explicit || skillNames.includes(match[1]!.toLowerCase()))) {
    skill = match[1]!.toLowerCase();
    rest = rest.slice(match[0].length);
  }
  const grouped: string[] = [];
  const folders = new Map<string, number>();
  for (const name of attachments) {
    if (name.startsWith("github:")) {
      grouped.push(name);
      continue;
    }
    const slash = name.indexOf("/");
    if (slash > 0) {
      const folder = name.slice(0, slash);
      if (!folders.has(folder)) grouped.push(folder);
      folders.set(folder, (folders.get(folder) ?? 0) + 1);
    } else grouped.push(name);
  }
  return {
    skill,
    attachments: grouped.map((name) => (folders.has(name) ? `${name}/ (${folders.get(name)} file)` : name)),
    text: rest.trim(),
  };
}

/** Replaces the typed text of a stored message, keeping its skill command and attached files. */
export function replaceUserText(content: string, text: string, skillNames: string[]): string {
  const start = content.search(new RegExp(ATTACHMENT_RE.source));
  const head = start < 0 ? content : content.slice(0, start);
  const blocks = start < 0 ? "" : content.slice(start);
  const prefix = parseUserMessage(head, skillNames).skill
    ? (head.match(/^\/skill\s+[\w-]+\s*/i) ?? head.match(/^\/[\w-]+\s*/))![0].trimEnd() + " "
    : "";
  return `${prefix}${text.trim()}${blocks}`;
}
