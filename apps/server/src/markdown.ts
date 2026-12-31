import { stripTerminalControls } from "./terminal";

export const MARKDOWN_ANSWER_INSTRUCTION = [
  "Format jawaban: tulis setiap jawaban dalam GitHub-flavored Markdown agar rapi saat dirender.",
  "Mulai dari hasil atau kesimpulan utama, lalu beri rinciannya sebagai daftar bila ada beberapa poin.",
  "Pakai heading pendek hanya bila jawaban punya beberapa bagian, tebal untuk istilah kunci, tabel untuk data berbentuk tabel, inline code untuk perintah, path, dan identifier, serta blok kode berpenanda bahasa untuk kode atau perintah multi-baris.",
  "Jangan pakai HTML mentah, jangan bungkus seluruh jawaban dalam blok kode, dan jangan buat blok kode yang tidak perlu.",
  "Jika mengutip output terminal mentah, bersihkan kode escape ANSI dan taruh outputnya di blok kode dengan penanda text.",
  "Jangan menempel JSON mentah hasil tool; ringkas hasilnya dengan kalimat dan daftar yang dapat dibaca.",
  "Tutup dengan satu pertanyaan lanjutan yang jelas hanya bila memang berguna. Jangan mengarang angka, tanggal, atau isi dokumen yang tidak kamu lihat.",
].join(" ");

const FENCE_LINE = /^(\s*)(`{3,}|~{3,})(.*)$/;

function fenceMarker(line: string): { char: string; length: number } | null {
  const match = FENCE_LINE.exec(line);
  if (!match) return null;
  return { char: match[2]![0]!, length: match[2]!.length };
}

function wholeAnswerFence(text: string): string | null {
  const trimmed = text.trim();
  const lines = trimmed.split("\n");
  if (lines.length < 2) return null;
  const first = /^(`{3,}|~{3,})([^\n`]*)$/.exec(lines[0]!.trim());
  if (!first) return null;
  const fence = first[1]!;
  const char = fence[0]!;
  const info = first[2]!.trim().toLowerCase();

  let end = lines.length - 1;
  while (end > 0 && !lines[end]!.trim()) end--;
  if (end <= 0) return null;
  const closing = /^(`{3,}|~{3,})\s*$/.exec(lines[end]!.trim());
  if (!closing || closing[1]![0] !== char || closing[1]!.length < fence.length) return null;

  const content = lines.slice(1, end).join("\n").trim();
  if (!content || content.includes(fence)) return null;
  if (info === "markdown" || info === "md") return content;
  if (info) return null;

  const looksLikeMarkdownProse =
    /^#{1,6}\s+\S/m.test(content) ||
    /^\s*(?:[-*+]|\d+[.)])\s+\S/m.test(content) ||
    /^\s*>/m.test(content) ||
    /^\|.+\|$/m.test(content) ||
    /\*\*[^*]+\*\*/.test(content);
  if (looksLikeMarkdownProse) return content;

  const firstLine = content.split("\n").find((line) => line.trim()) ?? "";
  const looksLikeCode =
    /^\s*(?:import|export|const|let|var|function|class|def|if|for|while|return|SELECT|INSERT|UPDATE|DELETE|git|bun|npm|pnpm|yarn)\b/.test(
      firstLine,
    ) || /^\s*[<{[]/.test(firstLine);
  return looksLikeCode ? null : content;
}

const LEGACY_TOOL_HEADER = /^Coding tool `([^`]+)` (selesai|gagal):\s*/;

function looksLikeTerminalBlock(lines: string[]): boolean {
  const text = lines.join("\n");
  if (/[╭╮╰╯│┌┐└┘├┤┬┴┼─━┃┏┓┗┛┣┫┳┻╋█]/.test(text)) return true;
  if (lines.some((line) => /^(?:◇|◆|●|○|◒|◐|◓|◑|\[?25[lh]\b)/.test(line.trim()))) return true;
  const traceHeader = lines.findIndex((line) =>
    /^(?:step|status|attempts?|duration|error|name|result)\b/i.test(line.trim()),
  );
  if (traceHeader >= 0) {
    const next = lines.slice(traceHeader + 1).find((line) => line.trim());
    if (next && /^(?:-{2,}\s+){2,}-{2,}$/.test(next.trim())) return true;
  }
  return lines.filter((line) => /^(?:Step|Status|Attempt|Duration|Error)\b/i.test(line.trim())).length >= 2;
}

function fenceTerminalBlocks(text: string): string {
  const lines = text.split("\n");
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const start = i;
    while (i < lines.length && lines[i]!.trim()) i++;
    const block = lines.slice(start, i);
    if (block.length > 1 && looksLikeTerminalBlock(block)) {
      out.push("```text", ...block, "```");
    } else {
      out.push(...block);
    }
    while (i < lines.length && !lines[i]!.trim()) {
      out.push("");
      i++;
    }
  }
  return out.join("\n");
}

function readableLegacyToolMessage(input: string): string | null {
  const match = LEGACY_TOOL_HEADER.exec(input.trim());
  if (!match) return null;
  const tool = match[1]!;
  const failed = match[2] === "gagal";
  const body = input.trim().slice(match[0].length).trim();
  const heading = failed ? "Operasi coding gagal dijalankan." : "Perintah selesai dijalankan.";

  if (tool === "apply_patch") {
    try {
      const parsed = JSON.parse(body) as { data?: unknown };
      if (Array.isArray(parsed.data)) {
        const paths = parsed.data
          .map((item) =>
            item && typeof item === "object" ? String((item as Record<string, unknown>).path ?? "") : "",
          )
          .filter(Boolean);
        if (paths.length) {
          return `${failed ? "Operasi coding gagal dijalankan." : "Perubahan file selesai."}\n\nFile berubah:\n\n${paths.map((path) => `- \`${path}\``).join("\n")}`;
        }
      }
    } catch {
      // Fall through to the fenced body.
    }
  }
  if (tool === "git_push") {
    return body ? `${heading}\n\n${fenceTerminalBlocks(body)}` : heading;
  }
  if (!body) return heading;
  return `${heading}\n\n${fenceTerminalBlocks(body)}`;
}

export const internalToolMarkup = /<\/?[｜|]DSML[｜|]\s*(?:calls|invoke|parameter|tool_calls)\b/i;

export function normalizeMarkdownAnswer(input: string): string {
  const cleaned = stripTerminalControls(input).trim();
  // Historical assistant messages can contain serialized calls in place of prose.
  if (/^(?:[\s*]*Hasil sementara[\s*]*)?<[/]?[｜|]DSML[｜|]/i.test(cleaned))
    return "Model tidak menghasilkan rangkuman yang dapat ditampilkan. Lihat hasil alat dan sumber di percakapan ini.";
  if (!cleaned) return "";
  const legacy = readableLegacyToolMessage(cleaned);
  const raw = (legacy ?? cleaned).replace(/\r\n?/g, "\n").trim();
  if (!raw) return raw;
  const prepared = legacy ? raw : fenceTerminalBlocks(raw);
  const unfenced = wholeAnswerFence(prepared);
  const text = unfenced ?? prepared;
  const lines = text.split("\n");
  const out: string[] = [];
  let fence: { char: string; length: number } | null = null;
  let blankRun = 0;
  for (const line of lines) {
    const marker = fenceMarker(line);
    if (fence) {
      if (marker && marker.char === fence.char && marker.length >= fence.length) fence = null;
      out.push(line.replace(/[ \t]+$/g, ""));
      blankRun = 0;
      continue;
    }
    if (marker && /^\s{0,3}/.test(line)) {
      fence = marker;
      out.push(line.replace(/[ \t]+$/g, ""));
      blankRun = 0;
      continue;
    }
    if (!line.trim()) {
      blankRun++;
      if (blankRun > 2) continue;
      out.push("");
      continue;
    }
    blankRun = 0;
    const fixed = line
      .replace(/[ \t]+$/g, "")
      .replace(/^(\s*)[-*+][ \t]+\[([ xX])\][ \t]+/, "$1- [$2] ")
      .replace(/^(\s{0,3})(#{1,6})([^\s#])/, "$1$2 $3")
      .replace(/^(\s{0,3})(#{1,6})\s+/, "$1$2 ")
      .replace(/^(\s*)([-*+])(?=\S)/, "$1$2 ")
      .replace(/^(\s*)(\d+[.)])(?=\S)/, "$1$2 ");
    out.push(fixed);
  }
  return out.join("\n").trim();
}
