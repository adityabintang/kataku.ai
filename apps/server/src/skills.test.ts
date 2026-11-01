import { describe, expect, test } from "bun:test";
import {
  composeMatchedSkillsPrompt,
  composeSkillsCatalog,
  extractExplicitSkillName,
  matchSkillsForMessage,
} from "./skills";
import type { SkillRow } from "./skills";

const skill = (over: Partial<SkillRow> = {}): SkillRow => ({
  id: "s1",
  name: "spreadsheet",
  description: "membuat laporan spreadsheet dari data kantor",
  instructions: "Buka spreadsheet, salin data, buat ringkasan.",
  use_count: 0,
  last_used_at: null,
  created_at: new Date().toISOString(),
  ...over,
});

describe("skills matching", () => {
  test("explicit /skill invocation matches by name", () => {
    const matched = matchSkillsForMessage([skill()], "/skill spreadsheet buat laporan");
    expect(matched.length).toBe(1);
    expect(matched[0].name).toBe("spreadsheet");
  });

  test("explicit invocation does not match other skills", () => {
    const other = skill({ id: "s2", name: "email" });
    const matched = matchSkillsForMessage([skill(), other], "/skill email");
    expect(matched.length).toBe(1);
    expect(matched[0].name).toBe("email");
  });

  test("keyword match on description", () => {
    const matched = matchSkillsForMessage([skill()], "tolong buat laporan spreadsheet bulanan");
    expect(matched.length).toBe(1);
  });

  test("no match on unrelated message", () => {
    const matched = matchSkillsForMessage([skill()], "halo, apa kabar?");
    expect(matched.length).toBe(0);
  });

  test("empty message matches nothing", () => {
    expect(matchSkillsForMessage([skill()], "   ").length).toBe(0);
  });

  test("extractExplicitSkillName parses name", () => {
    expect(extractExplicitSkillName("/skill spreadsheet")).toBe("spreadsheet");
    expect(extractExplicitSkillName("pakai /skill email dong")).toBe("email");
    expect(extractExplicitSkillName("tanpa skill")).toBe(null);
  });
});

describe("skills prompt composition", () => {
  test("catalog lists name and description", () => {
    const out = composeSkillsCatalog([skill()]);
    expect(out).toContain("# Skills yang tersedia");
    expect(out).toContain("**spreadsheet**");
    expect(out).toContain("membuat laporan spreadsheet");
    expect(out).toContain("/skill spreadsheet");
  });

  test("catalog empty when no skills", () => {
    expect(composeSkillsCatalog([])).toBe("");
  });

  test("matched prompt includes body only on explicit invocation", () => {
    const implicit = composeMatchedSkillsPrompt([skill()], { explicitInvocation: false });
    expect(implicit).toContain("# Skill aktif: spreadsheet");
    expect(implicit).not.toContain("Buka spreadsheet");
    const explicit = composeMatchedSkillsPrompt([skill()], { explicitInvocation: true });
    expect(explicit).toContain("Buka spreadsheet");
  });
});
