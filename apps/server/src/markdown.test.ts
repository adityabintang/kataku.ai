import { describe, expect, test } from "bun:test";
import { MARKDOWN_ANSWER_INSTRUCTION, normalizeMarkdownAnswer } from "./markdown";

describe("normalizeMarkdownAnswer", () => {
  test("cleans legacy coding-tool messages into readable markdown", () => {
    const input =
      "Coding tool `command_run` selesai:\n\n\n\u001b[38;5;250m████ SKILLS\u001b[0m\n\u001b[?25l│\n◇  Source: https://example.com/repo.git\n\u001b[?25h\u001b[1G\u001b[J◇  Repository cloned\n✓ remotion-best-practices";
    const output = normalizeMarkdownAnswer(input);
    expect(output).not.toContain("\u001b");
    expect(output).not.toContain("Coding tool `command_run` selesai:");
    expect(output).toContain("Perintah selesai dijalankan.");
    expect(output).toContain("```text");
    expect(output).toContain("████ SKILLS");
    expect(output).toContain("Repository cloned");
  });

  test("turns raw JSON tool results into a readable file list", () => {
    const input =
      "Coding tool `apply_patch` selesai:\n\n{\"ok\":true,\"data\":[{\"path\":\"landing/index.html\",\"action\":\"write\",\"created\":true}]}";
    const output = normalizeMarkdownAnswer(input);
    expect(output).toContain("File berubah:");
    expect(output).toContain("`landing/index.html`");
    expect(output).not.toContain("{\"ok\":true");
  });

  test("fences ASCII trace tables instead of leaving a setext separator", () => {
    const input =
      "Execution trace\n\nStep Status Attempts Duration Error\n--- --- --- --- ---\nfetch_data success 1 13 ms";
    const output = normalizeMarkdownAnswer(input);
    expect(output).toContain("```text");
    expect(output).toContain("fetch_data success 1 13 ms");
  });

  test("instruction requires GitHub-flavored Markdown", () => {
    expect(MARKDOWN_ANSWER_INSTRUCTION).toContain("GitHub-flavored Markdown");
    expect(MARKDOWN_ANSWER_INSTRUCTION).not.toContain("—");
  });

  test("unwraps prose accidentally wrapped in one code fence", () => {
    const wrapped = "```markdown\n# Ringkasan\n\n- Satu\n- Dua\n```";
    expect(normalizeMarkdownAnswer(wrapped)).toBe("# Ringkasan\n\n- Satu\n- Dua");
  });

  test("keeps a real code block intact", () => {
    const code = "```ts\nconst value = 1;\n```";
    expect(normalizeMarkdownAnswer(code)).toBe(code);
  });

  test("fixes common list and heading spacing without touching code fences", () => {
    const input = "##Ringkasan\r\n\r\n\r\n\r\n-Pertama\r\n1.Kedua\r\n```ts\r\n- still code\r\n```";
    const output = normalizeMarkdownAnswer(input);
    expect(output).toBe("## Ringkasan\n\n\n- Pertama\n1. Kedua\n```ts\n- still code\n```");
  });
});
