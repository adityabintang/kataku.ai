# Rencana Agent Coding dengan Daytona

Dokumen ini menjelaskan rancangan untuk menambahkan kemampuan coding agent ke
kataku.ai. Fokusnya adalah agent yang dapat membaca repository, mengubah kode,
menjalankan verifikasi, dan mengembalikan hasil yang dapat diaudit tanpa
menjalankan kode pengguna langsung di server utama.

## 1. Tujuan

Agent coding harus dapat:

- membuka repository atau workspace coding;
- membaca file dan mencari simbol atau teks;
- membuat perubahan kode secara terstruktur;
- menjalankan test, lint, typecheck, dan build;
- menampilkan diff sebelum perubahan dikirim atau di-commit;
- menghentikan pekerjaan yang sedang berjalan;
- melaporkan hasil, error, dan command yang benar-benar dijalankan.

Daytona digunakan sebagai execution plane untuk workspace terisolasi. Kataku
tetap menjadi control plane yang menangani user, agent, conversation, policy,
approval, audit, dan delivery hasil.

## 2. Kondisi kode saat ini

Fondasi tool-calling sudah tersedia:

- `apps/server/src/llm.ts` memiliki `ToolDef`, `ToolCall`, dan `LLMResult`.
- `apps/server/src/engine.ts` menjalankan loop tool-calling dengan batas
  beberapa putaran.
- `apps/server/src/shell-tool.ts` menyediakan shell read-only dengan approval.
- `apps/server/src/mcp.ts` menyediakan MCP untuk memory tools.

Batasan saat ini:

- shell tidak dapat menjalankan workflow coding penuh;
- belum ada workspace abstraction;
- belum ada filesystem tool;
- belum ada tool patch atau write;
- belum ada backend sandbox;
- argument tool belum divalidasi dengan schema per tool;
- hasil tool masih dominan berupa string;
- pesan assistant belum menyimpan `tool_calls` lengkap saat loop berlanjut;
- belum ada resource limit khusus untuk task coding.

## 3. Arsitektur yang disarankan

```text
User
  |
  v
Kataku API dan Engine
  |
  +-- Auth, organization, agent, conversation
  +-- Tool schema dan argument validation
  +-- Approval policy
  +-- Audit log dan task status
  |
  v
Coding tool dispatcher
  |
  v
CodingWorkspace interface
  |
  +-- Local test workspace
  +-- Daytona workspace adapter
  |
  v
Daytona sandbox
  |
  +-- Repository
  +-- Filesystem
  +-- Process execution
  +-- Tests dan build
```

Engine tidak boleh memanggil SDK Daytona secara langsung. Buat interface
workspace yang vendor-neutral agar testing dapat menggunakan fake workspace dan
backend lain dapat ditambahkan tanpa mengubah loop agent.

## 4. Tool coding tahap MVP

Tool berikut cukup untuk tahap pertama:

| Tool | Fungsi | Policy awal |
|---|---|---|
| `workspace_create` | Membuat workspace untuk task | Otomatis setelah policy valid |
| `workspace_open` | Membuka workspace yang masih aktif | Otomatis |
| `file_list` | Melihat isi folder | Otomatis |
| `file_read` | Membaca sebagian atau seluruh file terbatas | Otomatis |
| `file_search` | Mencari teks atau simbol | Otomatis |
| `apply_patch` | Menerapkan perubahan terstruktur | Approval atau mode trusted |
| `command_run` | Menjalankan command yang diizinkan | Allowlist dan timeout |
| `git_status` | Melihat status repository | Otomatis |
| `git_diff` | Melihat perubahan | Otomatis |
| `workspace_stop` | Menghentikan command atau task | Otomatis oleh owner |
| `workspace_destroy` | Menghapus workspace | Cleanup berbasis TTL atau approval |

Tool yang belum perlu diberikan pada MVP:

- `git_push`;
- `git_commit`;
- `deploy`;
- akses database production;
- shell bebas;
- browser dengan login;
- akses credential store;
- command privileged.

## 5. Contract workspace

Interface awal yang disarankan:

```ts
export interface CodingWorkspace {
  id: string;
  rootPath: string;

  list(input: ListFilesInput): Promise<ListFilesResult>;
  readFile(input: ReadFileInput): Promise<ReadFileResult>;
  search(input: SearchFilesInput): Promise<SearchFilesResult>;
  applyPatch(input: ApplyPatchInput): Promise<ApplyPatchResult>;
  exec(input: ExecInput): Promise<ExecResult>;
  status(): Promise<WorkspaceStatus>;
  diff(): Promise<GitDiffResult>;
  stop(): Promise<void>;
  destroy(): Promise<void>;
}
```

Setiap implementasi harus:

- menolak path di luar root workspace;
- menerapkan batas ukuran output;
- menerapkan timeout;
- mendukung cancellation;
- tidak membocorkan credential;
- mengembalikan hasil terstruktur;
- mencatat command dan status eksekusi.

Struktur modul yang disarankan:

```text
apps/server/src/coding/
  types.ts
  schemas.ts
  policy.ts
  tools.ts
  task-runner.ts
  workspace.ts
  adapters/
    local.ts
    daytona.ts
```

## 6. Schema dan hasil tool

Gunakan schema validation sebelum tool dijalankan. `zod` sudah tersedia di
server, sehingga dependency baru tidak diperlukan untuk bagian ini.

Contoh input `file_read`:

```ts
{
  path: string,
  startLine?: number,
  endLine?: number
}
```

Contoh input `command_run`:

```ts
{
  command: string,
  cwd?: string,
  timeoutMs?: number
}
```

Hasil internal sebaiknya memiliki bentuk konsisten:

```ts
export type ToolExecutionResult = {
  ok: boolean;
  stdout?: string;
  stderr?: string;
  exitCode?: number;
  durationMs?: number;
  truncated?: boolean;
  error?: {
    code: string;
    message: string;
  };
};
```

Error tidak boleh diubah menjadi fallback sukses atau pesan generik yang
menghilangkan penyebab kegagalan. Model perlu mengetahui apakah kegagalan
disebabkan oleh path invalid, permission, timeout, exit code, atau backend
Daytona.

## 7. Policy keamanan

### 7.1 Isolasi path

Semua path harus dinormalisasi dan diverifikasi berada di bawah root workspace.
Tolak:

```text
../secrets
..\secrets
C:\Users\...
/etc/passwd
```

Validasi ini harus dilakukan di Kataku sebelum adapter dipanggil dan di adapter
sebagai defense in depth.

### 7.2 Command policy

Command perlu diperlakukan berdasarkan command dan argumen, bukan hanya prefix
string.

Contoh yang dapat diizinkan otomatis setelah workspace aktif:

```text
git status
git diff
git log
bun test
bun run typecheck
bun run lint
bun run build
```

Contoh yang memerlukan approval:

```text
bun install
npm install
pnpm install
git commit
git push
database migration
deploy
```

Contoh yang harus ditolak:

```text
rm -rf
format
akses path di luar workspace
akses metadata service
perintah privileged
akses credential store
pengiriman source code atau secret ke URL eksternal
```

`command_run` harus memiliki:

- timeout per command;
- timeout total task;
- batas stdout dan stderr;
- pembatasan jumlah command;
- cancellation;
- redaksi secret pada output;
- status exit code yang sebenarnya.

### 7.3 Network

Gunakan dua mode sandbox:

1. **Restricted**: network dimatikan untuk test dan verifikasi lokal.
2. **Dependency install**: network dibuka sementara hanya untuk install dependency,
   kemudian dikembalikan ke restricted.

Jangan membuka network tanpa alasan karena dependency atau script build dapat
mengirim source code atau environment variable keluar dari sandbox.

### 7.4 Secret

Secret tidak boleh masuk ke:

- system prompt;
- argument tool;
- file repository;
- hasil tool;
- conversation history;
- log biasa.

Secret harus di-inject sebagai environment variable sandbox, diberi scope
minimum, disensor dari stdout/stderr, dan dicabut ketika task selesai.

## 8. Lifecycle task coding

```text
requested
  -> preparing
  -> workspace_ready
  -> running
  -> waiting_approval
  -> verifying
  -> completed
```

State error dan penghentian:

```text
preparing/running/verifying -> failed
preparing/running/verifying -> cancelled
```

Metadata minimum:

```text
task_id
organization_id
agent_id
user_id
conversation_id
sandbox_id
repository_url
branch
status
created_at
updated_at
expires_at
```

Cleanup harus berjalan ketika:

- task completed;
- task failed;
- task cancelled;
- TTL workspace terlampaui;
- organization melewati quota.

Untuk debugging, workspace dapat dipertahankan sementara dengan TTL pendek,
tetapi tidak boleh menjadi workspace permanen tanpa policy retention.

## 9. Alur kerja agent

1. User memberikan permintaan coding.
2. Kataku membuat task dan menentukan repository, branch, serta policy.
3. Adapter Daytona membuat atau mengambil sandbox.
4. Repository di-clone menggunakan credential dengan scope minimum.
5. Agent memakai `file_list`, `file_read`, dan `file_search`.
6. Agent mengusulkan perubahan melalui `apply_patch`.
7. Kataku melakukan validation dan approval sesuai policy.
8. Agent menjalankan test atau typecheck melalui `command_run`.
9. Agent membaca output dan memperbaiki patch bila diperlukan.
10. Kataku menjalankan `git_status` dan `git_diff`.
11. User menerima ringkasan perubahan dan hasil verifikasi.
12. Commit, push, atau pull request tetap merupakan aksi terpisah.

Hasil akhir minimum:

- daftar file yang berubah;
- ringkasan perubahan;
- command yang benar-benar dijalankan;
- hasil test atau build;
- error yang masih tersisa;
- status diff;
- status commit atau push, jika memang dilakukan.

## 10. Perubahan pada LLM dan engine

Sebelum tool coding ditambahkan, perbaiki contract message agar tool call
assistant tersimpan lengkap. `LLMMessage` saat ini memiliki role, content,
tool call id, dan name, tetapi belum memiliki daftar `tool_calls`.

Bentuk yang disarankan:

```ts
export interface LLMMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  toolCallId?: string;
  name?: string;
  toolCalls?: ToolCall[];
}
```

Adapter OpenAI-compatible harus memetakan `toolCalls` assistant ke bentuk
`tool_calls` yang diwajibkan API. Tanpa ini, beberapa provider dapat menolak
putaran lanjutan setelah tool dipanggil.

Di engine:

- pisahkan builtin tools dan coding tools;
- pilih tool set berdasarkan mode agent atau task;
- gunakan schema validation sebelum `runTool`;
- gunakan `AbortSignal` sampai ke adapter workspace;
- simpan event `tool_started`, `tool_finished`, `tool_failed`, dan
  `approval_requested`;
- bedakan error tool dari jawaban model;
- tetapkan batas total durasi dan jumlah tool call per task.

## 11. Integrasi Daytona

Adapter Daytona perlu membungkus operasi berikut:

```text
create sandbox
start sandbox
clone repository
read/write files
search files
execute command
collect logs
stop process
stop sandbox
destroy sandbox
```

Konfigurasi Daytona sebaiknya berasal dari environment server, bukan dari
prompt atau database yang dapat diubah agent. Minimal konfigurasi:

```text
DAYTONA_API_KEY
DAYTONA_API_URL
DAYTONA_DEFAULT_IMAGE
DAYTONA_DEFAULT_TIMEOUT_MS
DAYTONA_WORKSPACE_TTL_MS
DAYTONA_MAX_OUTPUT_CHARS
```

Nama environment variable dapat disesuaikan setelah API Daytona yang dipakai
ditetapkan. Jangan mengunci implementasi pada bentuk SDK sebelum versi SDK,
endpoint, dan model lifecycle yang digunakan sudah dipilih.

## 12. Database dan audit

Tambahkan tabel terpisah untuk lifecycle task, bukan mencampurnya dengan
conversation message:

```text
coding_tasks
coding_workspaces
coding_tool_events
coding_approvals
```

Data audit minimum:

- actor dan organization;
- nama tool;
- input yang sudah disensor;
- workspace id;
- waktu mulai dan selesai;
- status;
- exit code;
- error code;
- ukuran output;
- approval yang terkait.

Jangan menyimpan API key, token repository, atau secret environment ke tabel
audit.

## 13. Testing

### Unit test

- validasi path;
- validasi schema tiap tool;
- command allowlist;
- command denial;
- redaksi secret;
- output truncation;
- timeout;
- cancellation;
- state transition task;
- mapping tool call LLM.

### Integration test

- fake workspace menjalankan seluruh tool MVP;
- task gagal saat command exit non-zero;
- task berhenti setelah cancellation;
- approval write bekerja;
- workspace dihancurkan setelah TTL;
- dua organization tidak dapat mengakses workspace satu sama lain.

### Daytona test

Gunakan sandbox test khusus dan repository fixture kecil. Jangan menjalankan
test integrasi Daytona pada repository production atau menggunakan credential
production.

## 14. Tahapan implementasi

### Tahap 1: contract dan local fake workspace

- buat `CodingWorkspace`;
- buat schema input dan output;
- buat fake workspace untuk test;
- implementasikan `file_list`, `file_read`, `file_search`;
- implementasikan `apply_patch`;
- implementasikan `git_status` dan `git_diff`;
- tambahkan audit event dasar.

### Tahap 2: command execution terkontrol

- implementasikan `command_run`;
- tambahkan parser atau allowlist berbasis command dan argumen;
- tambahkan timeout, output limit, cancellation, dan redaction;
- tambahkan approval untuk install dan command berisiko.

### Tahap 3: task lifecycle

- buat tabel task dan workspace;
- buat task runner;
- tambahkan status dan cleanup;
- hubungkan `/stop` dengan process dan workspace cancellation;
- tambahkan quota per organization.

### Tahap 4: Daytona adapter

- tambahkan client Daytona;
- buat sandbox per coding task;
- clone repository;
- implementasikan operasi `CodingWorkspace`;
- verifikasi lifecycle cleanup;
- tambahkan restricted network mode.

### Tahap 5: delivery

- tampilkan diff pada dashboard;
- tambahkan approval commit dan push;
- tambahkan export patch atau pull request;
- tambahkan observability dan metrik;
- dokumentasikan konfigurasi deployment.

## 15. Keputusan desain

| Keputusan | Alasan |
|---|---|
| Daytona menjadi backend sandbox, bukan bagian dari engine | Engine tetap vendor-neutral dan mudah diuji |
| `apply_patch` lebih dahulu daripada shell bebas | Perubahan lebih mudah divalidasi dan diaudit |
| Commit dan push dipisahkan dari coding task | Mengurangi risiko perubahan terkirim tanpa konfirmasi |
| Network restricted sebagai default | Mengurangi exfiltration dan supply-chain risk |
| Fake workspace dibuat sebelum Daytona adapter | Contract dapat diuji tanpa biaya atau ketergantungan vendor |
| Tool result terstruktur | Model dan UI dapat membedakan error, output, timeout, dan approval |

## 16. Definition of done untuk MVP

MVP dianggap selesai jika:

- agent dapat membaca repository melalui tool;
- agent dapat mengusulkan dan menerapkan patch;
- semua path dibatasi ke workspace;
- command yang berjalan berasal dari policy;
- test atau typecheck dapat dijalankan dengan timeout;
- user dapat menghentikan task;
- diff tersedia sebelum delivery;
- error dikembalikan secara eksplisit;
- task dan tool event tercatat tanpa secret;
- sandbox dibersihkan sesuai TTL;
- seluruh unit dan integration test yang relevan lulus.
