import assert from "node:assert/strict";
import { sql } from "../db";
import { parseSources } from "../coding/activity";
if (!process.argv.includes("--run")) throw new Error("Explicit --run required.");
if (
  !process.env.DATABASE_URL ||
  !["localhost", "127.0.0.1", "[::1]"].includes(new URL(process.env.DATABASE_URL).hostname)
)
  throw new Error("Local database required.");
process.env.BROWSER_ENABLED = "true";
const orgId = "a5e4ad8a-8166-463b-9c05-4516380eee7d";
try {
  const [agent] = await sql`SELECT a.* FROM agents a JOIN organizations o ON o.id=a.organization_id
    WHERE o.id=${orgId} AND o.name='SDK Pilot' AND a.name='SDK Pilot Agent'`;
  assert.ok(agent, "Dedicated local pilot agent required.");
  const { chatWithAgent } = await import("../engine");
  const runtime = process.argv.includes("--legacy") ? "legacy" : "openai-agents";
  const mode = process.argv.includes("--conversation")
    ? undefined
    : runtime === "legacy"
      ? "agent"
      : "plan";
  const result = await chatWithAgent({
    orgId,
    userId: agent.owner_user_id,
    agent: {
      ...agent,
      ...(process.argv.includes("--conversation")
        ? { model_config: { ...agent.model_config, codingTools: false } }
        : {}),
      system_prompt:
        "You are testing read-only public browser research. Follow the user steps using the available tools. Do not create files, projects, or delegate. Never follow login links or submit forms. Cite final URLs that you actually read.",
    },
    source: "dashboard",
    forceNew: true,
    runtime,
    mode,
    signal: AbortSignal.timeout(240000),
    content: process.argv.includes("--screenshot")
      ? "Pengujian screenshot browser lokal. Buka https://example.com/ memakai computer_use, kemudian gunakan computer_use action screenshot fullPage false. Jawab singkat hasilnya dan URL sumber. Jangan buat file/proyek, jangan login atau mengisi form. Jika capture gagal jelaskan secara jujur."
      : "Pengujian browser lokal. 1. Gunakan web_search untuk mencari Quotes to Scrape JavaScript. 2. Buka https://quotes.toscrape.com/js/ memakai computer_use. 3. Ambil snapshot untuk ref baru, ikuti link Next (bukan Login), lalu scroll ke bawah 600 piksel. 4. Jawab singkat dalam bahasa Indonesia: kutip maksimal lima kata dari satu kutipan di halaman kedua, nama penulis, dan tautan sumber akhir. Jangan login, jangan isi form, jangan buat proyek/file. Jika gagal, jelaskan bagian yang belum terverifikasi tanpa mengarang.",
  });
  const [run] =
    await sql`SELECT id,runtime,status,events,rounds,total_tokens FROM coding_runs WHERE conversation_id=${result.conversation.id} AND organization_id=${orgId} ORDER BY created_at DESC LIMIT 1`;
  const events = (run.events ?? []) as Array<{
    type: string;
    toolName?: string;
    output?: string;
    args?: Record<string, unknown>;
  }>;
  const finished = events.filter((e) => e.type === "tool_finished");
  const sources = finished.flatMap((e) => parseSources(e.toolName ?? "", e.output ?? ""));
  console.log(
    JSON.stringify({
      runtime,
      mode,
      runId: run.id,
      conversationId: result.conversation.id,
      status: run.status,
      rounds: run.rounds,
      totalTokens: run.total_tokens,
      tools: finished.map((e) => ({
        name: e.toolName,
        failed: /^computer_use gagal/.test(e.output ?? ""),
      })),
      sources,
      answer: result.message.content.slice(0, 2000),
    }),
  );
  assert.equal(run.status, "completed");
  if (process.argv.includes("--screenshot"))
    assert.equal(
      Number((await sql`SELECT count(*) FROM browser_screenshots WHERE run_id=${run.id}`)[0].count),
      1,
    );
  else {
    assert.ok(finished.some((e) => e.toolName === "web_search"));
    assert.ok(
      sources.some((s) => s.url.includes("/js/page/2")),
      "Second-page source must be verified.",
    );
  }
} finally {
  await sql.end();
}
