/** Live multi-turn pilot. Writes only disposable artifacts in the authorized local organization. */
import assert from "node:assert/strict";
import { sql } from "../db";
import { config } from "../config";
import { loadArtifactReferences } from "../artifacts";
import { agentRuntimeConfig } from "./config";
import { claimRecoverableInlineRun, releaseRunLease } from "./queue";
import { PersistentAgentWorker } from "./worker";
import { handleLeasedRun } from "./handler";

const orgId = "a5e4ad8a-8166-463b-9c05-4516380eee7d";
try {
  assert.ok(process.argv.includes("--run"), "Explicit --run required");
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(new URL(config.databaseUrl).hostname));
  const [agent] = await sql`SELECT a.* FROM agents a JOIN organizations o ON o.id=a.organization_id
    JOIN organization_members m ON m.organization_id=o.id AND m.user_id=a.owner_user_id AND m.role='owner'
    WHERE o.id=${orgId} AND o.name='SDK Pilot' AND a.name='SDK Pilot Agent'`;
  assert.ok(agent);
  agentRuntimeConfig.pilotOrganizationIds.add(orgId);
  const { chatWithAgent } = await import("../engine");
  const scope = { orgId, userId: agent.owner_user_id as string };
  let conversationId: string | undefined;
  const resumeIndex = process.argv.indexOf("--resume");
  if (resumeIndex>=0) {
    conversationId = process.argv[resumeIndex+1];
    assert.ok(conversationId, "--resume requires the interrupted initial conversation ID");
    const [count] = await sql`SELECT count(*)::int AS total FROM coding_runs
      WHERE organization_id=${orgId} AND conversation_id=${conversationId}`;
    assert.equal(count?.total, 1, "Resume supports only the first interrupted step; later steps require inspection");
    const [saved] = await sql`SELECT id,status FROM coding_runs WHERE organization_id=${orgId}
      AND conversation_id=${conversationId!} AND agent_id=${agent.id} ORDER BY created_at DESC LIMIT 1`;
    assert.ok(saved, "Pilot conversation required");
    if (saved.status!=="completed") {
      const lease = await claimRecoverableInlineRun("inline-local-pilot-recovery", agentRuntimeConfig.leaseMs);
      assert.ok(lease, "Run is not ready to recover; do not create a replacement");
      if (lease.id!==saved.id) {
        await releaseRunLease(lease);
        throw new Error("Another run was selected; released without dispatch");
      }
      const worker = new PersistentAgentWorker(handleLeasedRun);
      await worker.runClaimed(lease);
      await worker.stop();
    }
  }
  let revisionId: string | undefined;
  let originalContent: string | undefined;
  for (const [index, scenario] of [
    { mode: "plan" as const, content: "Buat dokumen Markdown sdk-pilot-profile.md memakai save_document: spesifikasi halaman profil statis untuk Rani, profesi penulis, dengan bagian Tentang dan Kontak (rani@example.test). Sertakan tiga acceptance criteria. Jangan membuat workspace atau menjalankan command." },
    { mode: "plan" as const, content: "Revisi dokumen terlampir memakai save_document dan baseRevisionId yang tepat. Pertahankan Rani, profesi penulis, Tentang dan Kontak. Tambahkan bagian Portofolio dengan dua proyek berjudul Cerita Pagi dan Catatan Senja. Simpan sebagai versi baru dokumen yang sama. Jangan membuat workspace atau menjalankan command." },
    { mode: "agent" as const, content: "Berdasarkan spesifikasi revisi terlampir, buat SATU file mandiri sdk-pilot-profile.html melalui save_output_file. HTML semantik berbahasa Indonesia, CSS inline, viewport mobile, tampilkan Rani, penulis, Tentang, Kontak rani@example.test, Portofolio Cerita Pagi dan Catatan Senja. Tanpa JavaScript, resource eksternal, workspace, atau command." },
  ].entries()) {
    const start = performance.now();
    const result = index===0 && resumeIndex>=0 ? { conversation: { id: conversationId! } } : await chatWithAgent({ ...scope, agent, source: "dashboard", channelRole: "owner",
      forceNew: index===0, conversationId, mode: scenario.mode, content: scenario.content,
      references: revisionId ? await loadArtifactReferences(scope, [revisionId]) : [],
      signal: AbortSignal.timeout(120_000) });
    conversationId = result.conversation.id;
    const [run] = await sql`SELECT id,runtime,status,total_tokens FROM coding_runs
      WHERE organization_id=${orgId} AND conversation_id=${conversationId!} ORDER BY created_at DESC LIMIT 1`;
    console.log(JSON.stringify({ scenario: index, conversationId, runId: run?.id, runtime: run?.runtime,
      status: run?.status, totalTokens: run?.total_tokens, durationMs: Math.round(performance.now()-start) }));
    assert.equal(run?.runtime, "openai-agents");
    assert.equal(run?.status, "completed");
    const revisions = await sql`SELECT v.id,v.version,v.content FROM chat_artifacts a
      JOIN chat_artifact_revisions v ON v.artifact_id=a.id WHERE a.organization_id=${orgId}
      AND a.user_id=${scope.userId} AND a.source_key=${`document:${conversationId}:sdk-pilot-profile.md`}
      ORDER BY v.version`;
    assert.equal(revisions.length, index===0 ? 1 : 2);
    if (index===0) originalContent = revisions[0]!.content;
    assert.equal(revisions[0]!.content, originalContent, "Revision 1 must remain immutable");
    const latest = revisions.at(-1)!;
    for (const text of ["Rani", "penulis", "Tentang", "Kontak", "rani@example.test"]) assert.ok(latest.content.includes(text), `Document missing ${text}`);
    if (index>0) for (const text of ["Portofolio", "Cerita Pagi", "Catatan Senja"]) assert.ok(latest.content.includes(text));
    revisionId = latest.id;
    if (index===2) {
      const files = await sql`SELECT v.content FROM chat_artifacts a JOIN chat_artifact_revisions v ON v.artifact_id=a.id
        WHERE a.organization_id=${orgId} AND a.user_id=${scope.userId}
        AND a.source_key=${`file:${conversationId}:sdk-pilot-profile.html`}`;
      assert.equal(files.length, 1);
      const html = files[0]!.content as string;
      for (const text of ["Rani", "penulis", "Tentang", "Kontak", "rani@example.test", "Portofolio", "Cerita Pagi", "Catatan Senja", "viewport"]) assert.ok(html.includes(text), `HTML missing ${text}`);
      assert.ok(!/<script\b|https?:\/\//i.test(html), "Standalone HTML must not load scripts or external resources");
    }
  }
  console.log("Live pilot document creation, pinned revision, immutable history and HTML handoff passed");
} finally {
  agentRuntimeConfig.pilotOrganizationIds.delete(orgId);
  await sql.end();
}
