/** Development-only page showing every chat component and its states with sample data. */
import { CalendarDays, FileText, Folder, Wrench } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { ChainOfThought, Confirmation, Reasoning, SandboxRun, StackTrace, Subagent, Task, Terminal, Tool } from "./activity";
import { Context, Plan, Queue, Sources } from "./agent-state";
import { Attachment, ModelSelector, PromptInput } from "./composer";
import { Artifact, Canvas, Commit, FileTree, WebPreview } from "./outputs";
import { statusText, StatusIcon, toolLabel, Trace } from "./primitives";
import { buildGraph, buildRunView, type CodingRun, type StepView, type ViewStatus } from "./run-view";
import { Checkpoint, Marker, MessageBranch, MessageScroller } from "./thread";
import "./chat.css";

const at = (second: number) => `2026-01-01T09:00:${String(second).padStart(2, "0")}.000Z`;

const step = (status: ViewStatus, extra: Partial<StepView> = {}): StepView => ({
  kind: "tool",
  id: `contoh-${status}-${extra.toolName ?? "file_read"}`,
  toolName: "file_read",
  detail: "file_read src/app.ts",
  args: { path: "src/app.ts" },
  status,
  output: status === "running" ? undefined : "export const port = 3000;",
  durationMs: status === "running" ? undefined : 240,
  at: at(1),
  ...extra,
});

const jsStack = `Error: Koneksi ditolak
    at connect (src/db.ts:14:9)
    at start (src/server.ts:31:3)
    at processTicksAndRejections (node:internal/process/task_queues:95:5)`;

const sampleRun: CodingRun = {
  id: "run-contoh",
  status: "completed",
  events: [
    { type: "tool_started", toolCallId: "a", toolName: "web_search", detail: "web_search", at: at(1) },
    { type: "tool_finished", toolCallId: "a", toolName: "web_search", status: "done", at: at(2) },
    { type: "tool_started", toolCallId: "b", toolName: "delegate_to_agent", at: at(3) },
    {
      type: "subagent",
      toolCallId: "b",
      at: at(4),
      subagent: {
        id: "b", name: "Peneliti", model: "model-contoh", task: "Periksa panduan resmi", status: "done",
        steps: [{ toolCallId: "c", toolName: "web_search", status: "done", output: "Hasil pencarian contoh" }],
        result: "Panduan menyarankan **satu** port.", durationMs: 4200,
      },
    },
    { type: "tool_finished", toolCallId: "b", toolName: "delegate_to_agent", status: "done", at: at(5) },
    { type: "tool_started", toolCallId: "d", toolName: "command_run", detail: "bun test", args: { command: "bun test" }, at: at(6) },
    { type: "tool_finished", toolCallId: "d", toolName: "command_run", status: "failed", exitCode: 1, output: "1 test gagal", at: at(7) },
  ],
};

const changes = [
  { path: "src/app.ts", action: "update", added: 3, removed: 1, patch: "-const port = 80;\n+const port = 3000;\n+export { port };" },
  { path: "src/lib/log.ts", action: "create", added: 2, removed: 0, patch: "+export const log = console.log;" },
  { path: "README.md", action: "update", added: 1, removed: 0, patch: "+Jalankan dengan bun start." },
];

function Section({ name, children }: { name: string; children: ReactNode }) {
  return (
    <section className="ai-gallery-section" aria-labelledby={`g-${name}`}>
      <h2 id={`g-${name}`}>
        {name} <span className="ai-badge">data contoh</span>
      </h2>
      {children}
    </section>
  );
}

function ScrollerDemo() {
  const [turns, setTurns] = useState(["Pertanyaan contoh 1", "Pertanyaan contoh 2"]);
  const [token, setToken] = useState(0);
  return (
    <>
      <div className="ai-gallery-scroller">
        <MessageScroller conversation="contoh" anchorToken={token} busy={false}>
          {turns.map((question, index) => (
            <div key={index} className="chat-turn" data-turn>
              <div className="msg-row user"><div className="msg user">{question}</div></div>
              <p>Jawaban contoh. {"Baris tambahan agar transkrip cukup panjang untuk digulir. ".repeat(4)}</p>
            </div>
          ))}
        </MessageScroller>
      </div>
      <button
        type="button"
        className="ghost"
        onClick={() => {
          setTurns((current) => [...current, `Pertanyaan contoh ${current.length + 1}`]);
          setToken((value) => value + 1);
        }}
      >
        Tambah pertanyaan
      </button>
    </>
  );
}

const sampleAgent = { id: "contoh", modelConfig: { model: "model-contoh-a", baseUrl: "https://contoh", providerName: "Contoh" } };

function ComposerDemo() {
  const textarea = useRef<HTMLTextAreaElement>(null);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [files, setFiles] = useState(["catatan.md"]);
  const [agent, setAgent] = useState(sampleAgent);
  return (
    <div className="composer-anchor">
      <PromptInput
        textareaRef={textarea}
        value={value}
        onChange={setValue}
        onSubmit={() => setBusy(true)}
        placeholder="Tulis pesan contoh"
        disabled={false}
        busy={busy}
        onStop={() => setBusy(false)}
        canSend={value.trim().length > 0}
        sendLabel="Kirim pesan"
        status={<Context usage={{ model: "model-contoh-a", inputTokens: 8420, outputTokens: 2240, reasoningTokens: 980, estimated: false, contextWindow: 128_000 }} />}
        attachments={files.length > 0 && (
          <ul className="ai-attachments">
            {files.map((name) => (
              <Attachment key={name} icon={<FileText size={16} />} name={name} meta="2 KB · siap" onRemove={() => setFiles([])} />
            ))}
          </ul>
        )}
        tools={
          <ModelSelector
            agent={agent}
            onSaved={setAgent}
            onOpenSettings={() => setValue("Pengaturan dibuka dari pemilih model")}
            loadModels={async () => ({ models: ["model-contoh-a", "model-contoh-b"], connected: true })}
            saveModel={async (model) => ({ ...agent, modelConfig: { ...agent.modelConfig, model } })}
          />
        }
      />
    </div>
  );
}

export default function Gallery() {
  const [version, setVersion] = useState(1);
  const [restored, setRestored] = useState(false);
  const [decision, setDecision] = useState("pending");
  const [running, setRunning] = useState(true);
  const [kept, setKept] = useState(true);
  const [opened, setOpened] = useState(false);
  const view = buildRunView(sampleRun, []);
  return (
    <main className="ai-gallery">
      <header>
        <h1>Komponen chat</h1>
        <p>Halaman ini hanya ada di mode development. Semua isinya data contoh, bukan hasil agent.</p>
      </header>

      <Section name="Trace">
        <Trace icon={<Wrench size={14} />} title="Baris tanpa isi" meta="statis" />
        <Trace icon={<Wrench size={14} />} title="Baris yang bisa dibuka">Isi baris.</Trace>
        <Trace title="Sedang berjalan" shimmer />
        <p className="ai-gallery-statuses">
          {(Object.keys(statusText) as ViewStatus[]).map((status) => (
            <span key={status}><StatusIcon status={status} /> {statusText[status]}</span>
          ))}
        </p>
      </Section>
      <Section name="Reasoning">
        <Reasoning block={{ kind: "reasoning", id: "r1", text: "Memeriksa **konfigurasi** dulu.", durationMs: 1800, streaming: false, at: at(1) }} />
        <Reasoning block={{ kind: "reasoning", id: "r2", text: "Membandingkan dua pilihan port.", streaming: true, at: at(2) }} />
      </Section>
      <Section name="Tool">
        {(["running", "done", "failed", "approval_required", "rejected", "expired", "stopped"] as ViewStatus[]).map((status) => (
          <Tool key={status} step={step(status, status === "failed" ? { error: "File tidak ditemukan.", output: undefined } : {})} />
        ))}
      </Section>
      <Section name="Chain of Thought">
        <ChainOfThought active={false} failed={false} items={view.items} />
        <ChainOfThought active failed={false} items={[step("done"), step("running", { toolName: "file_search" })]} />
      </Section>
      <Section name="Task">
        <Task title="Periksa konfigurasi" steps={2} running={false}>
          <Tool step={step("done")} />
          <Tool step={step("done", { toolName: "file_list" })} />
        </Task>
      </Section>
      <Section name="Terminal">
        <Terminal command="git status" output={"On branch main\nnothing to commit"} exitCode={0} />
        <Terminal command="bun dev" output="Menyalakan server…" running={running} onStop={() => setRunning(false)} />
      </Section>
      <Section name="Stack Trace">
        <StackTrace stack={jsStack} defaultOpen />
      </Section>
      <Section name="Sandbox Run">
        <SandboxRun step={step("failed", { toolName: "command_run", args: { command: "bun test", cwd: "." }, output: "1 test gagal", exitCode: 1 })} />
        <SandboxRun step={step("running", { toolName: "command_run", args: { command: "bun run build" }, log: "Membangun…\n" })} />
      </Section>
      <Section name="Subagent">
        <Subagent data={view.subagents.b!} active={false} />
        <Subagent active data={{ id: "s2", name: "Penulis", model: "model-contoh", task: "Susun ringkasan", status: "running", steps: [{ toolCallId: "x", toolName: "search_memory", status: "running" }] }} />
      </Section>
      <Section name="Confirmation">
        <Confirmation
          approval={{ id: "p1", status: decision, kind: "shell", command: "rm -r build", cwd: "/workspace", result: "Selesai." }}
          busy={false}
          onDecide={(value) => setDecision(value === "approved" ? "executed" : "rejected")}
        />
        {["approved", "expired", "failed"].map((status) => (
          <Confirmation key={status} approval={{ id: status, status, kind: "coding", toolName: "git_push", command: "git push" }} busy={false} onDecide={() => undefined} />
        ))}
      </Section>
      <Section name="Plan">
        <Plan active plan={{ title: "Perbaiki server", steps: [{ title: "Baca konfigurasi", status: "completed" }, { title: "Ubah port", status: "in_progress" }, { title: "Jalankan tes", status: "pending" }] }} />
      </Section>
      <Section name="Queue">
        <Queue active todos={[{ content: "Ubah port", status: "in_progress" }, { content: "Perbarui README", status: "pending" }, { content: "Baca konfigurasi", status: "completed" }]} />
      </Section>
      <Section name="Sources">
        <Sources sources={[{ url: "https://developer.mozilla.org/", title: "MDN Web Docs" }, { url: "https://bun.sh/docs", title: "Dokumentasi Bun" }]} />
      </Section>
      <Section name="Context">
        <div className="composer-anchor ai-gallery-context">
          <Context usage={{ model: "model-hampir-penuh", inputTokens: 118_000, outputTokens: 4000, estimated: false, contextWindow: 128_000 }} />
          <Context usage={{ model: "model-tanpa-kapasitas", inputTokens: 3200, outputTokens: 400, estimated: true }} />
        </div>
      </Section>
      <Section name="Artifact">
        <Artifact
          artifact={{ artifactId: "a", revisionId: "r", name: "ringkasan.md", kind: "document", version: 2, bytes: 1840 }}
          orgId=""
          onOpen={() => setOpened(true)}
          loadContent={async () => "# Ringkasan contoh\n\nIsi dokumen contoh."}
        />
        {opened && <p className="ai-note" role="status">Contoh: di chat, nama artifact membuka dialog artifact.</p>}
      </Section>
      <Section name="File Tree">
        <FileTree changes={changes} defaultSelected="src/app.ts" />
      </Section>
      <Section name="Commit">
        <Commit commit={{ hash: "3f2a9c1d5b7e8f0a1c2d3e4f5a6b7c8d9e0f1a2b", shortHash: "3f2a9c1", author: "kataku-agent", date: at(0), message: "Ubah port server\n\nContoh isi commit.", files: [{ path: "src/app.ts", status: "modified", added: 3, removed: 1 }, { path: "src/lib/log.ts", status: "added", added: 2, removed: 0 }, { path: "lama.txt", status: "deleted", added: 0, removed: 4 }] }} />
      </Section>
      <Section name="Canvas">
        <Canvas graph={buildGraph(view, "completed", "Agent contoh", toolLabel)} />
      </Section>
      <Section name="Web Preview">
        <WebPreview url={location.origin}>
          <iframe title="Preview contoh" srcDoc="<p style='font:16px sans-serif;padding:16px'>Halaman contoh</p>" />
        </WebPreview>
      </Section>
      <Section name="Attachment">
        <ul className="ai-attachments">
          {kept && <Attachment icon={<FileText size={16} />} name="catatan.md" meta="2 KB · siap" onRemove={() => setKept(false)} />}
          <Attachment icon={<Folder size={16} />} name="proyek/" meta="Membaca 3 dari 8 file" state="loading" progress={38} />
          <Attachment icon={<FileText size={16} />} name="foto.png" meta="Format belum didukung." state="failed" />
        </ul>
      </Section>
      <Section name="Model Selector dan Prompt Input">
        <ComposerDemo />
      </Section>
      <Section name="Marker">
        <Marker separator icon={<CalendarDays size={12} />}>Hari ini</Marker>
        <Marker>Beralih ke mode Agent</Marker>
      </Section>
      <Section name="Checkpoint">
        <Checkpoint label="Jawaban contoh" onRestore={() => setRestored(true)} />
        {restored && <p className="ai-note" role="status">Contoh: percakapan dipulihkan.</p>}
      </Section>
      <Section name="Message Branch">
        <MessageBranch ids={["1", "2", "3"]} index={version} onSelect={(id) => setVersion(Number(id) - 1)} />
      </Section>
      <Section name="Message Scroller">
        <ScrollerDemo />
      </Section>
    </main>
  );
}
