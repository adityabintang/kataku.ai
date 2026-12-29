# kataku.ai

Platform AI agent dengan dashboard chat dan channel Telegram.

## Stack

- Bun + TypeScript (server), React + Vite (dashboard), Postgres + Row-Level Security, Biome.

## Prasyarat

- Bun 1.x
- Postgres lokal berjalan (buat database `kataku`)

```sql
CREATE DATABASE kataku;
```

## Menjalankan Project

### 1. Prasyarat

- Bun 1.x terpasang (`bun --version`)
- Postgres lokal berjalan di port 5432
- File `apps/server/.env` ada (copy dari `.env.example` di root, lalu isi `DATABASE_URL`, `ENCRYPTION_KEY`, dan `SESSION_SECRET`)

```powershell
Copy-Item .env.example apps/server/.env
```

### 2. Buat database dan jalankan migrasi (sekali)

```sql
CREATE DATABASE kataku;
```

```powershell
bun install
bun run --cwd apps/server db:migrate
```

### 3. Jalankan dua proses (dua terminal terpisah, dibiarkan tetap hidup)

```powershell
bun run dev:server   # API di http://localhost:3001
bun run dev:web      # dashboard di http://localhost:5173
```

Di Windows, bila `bun` belum dikenali di terminal baru, refresh PATH dulu:

```powershell
$env:Path = [System.Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [System.Environment]::GetEnvironmentVariable('Path','User')
```

### 4. Verifikasi

- `curl http://localhost:3001/health` menghasilkan `{"ok":true,"smtpEnabled":false}`
- Buka `http://localhost:5173/`, register akun baru, buat agent, lalu kirim `/help` di chat
- Untuk berhenti: hentikan kedua proses dev (Ctrl+C). Postgres tidak perlu dimatikan

### Catatan

- Tanpa SMTP (`SMTP_HOST` kosong): verifikasi email dinonaktifkan, akun langsung aktif, dan email undangan/verifikasi dicetak ke log server (console mailer)
- Chat LLM sungguhan butuh BYOK OpenAI key asli yang disimpan lewat panel LLM BYOK di dashboard. Tanpa itu, hanya slash command (`/help`, `/status`, `/skills`, `/whoami`) yang menjawab lokal
- Telegram butuh bot token asli dan `PUBLIC_URL` yang bisa diakses publik agar webhook terpasang
- GitHub OAuth membutuhkan `GITHUB_CLIENT_ID` dan `GITHUB_CLIENT_SECRET`. Redirect URI-nya adalah
  `${PUBLIC_URL}/api/auth/oauth/github/callback`.
- GitHub App webhook membutuhkan `GITHUB_WEBHOOK_SECRET`. Webhook URL-nya adalah
  `${PUBLIC_URL}/webhooks/github`. `PUBLIC_URL` harus HTTPS dan dapat diakses GitHub.
- Panel settings tidak tampil pada viewport ≤1100px (breakpoint saat ini)

### Agent coding

Aktifkan **Agent coding** pada Pengaturan agent untuk memberi akses ke workspace
Daytona yang terisolasi. Agent dapat membaca file, membuat patch, menjalankan
verifikasi yang diizinkan, dan menampilkan status tool serta diff di percakapan.
Patch dan command yang dianggap berisiko selalu muncul sebagai persetujuan di
dashboard. Jangan simpan API key Daytona di source control, dan rotasi key
segera bila pernah masuk log, screenshot, atau repository.

Konfigurasi lokal:

```powershell
Copy-Item .env.example apps/server/.env
# Isi DAYTONA_API_KEY hanya di apps/server/.env
bun run --cwd apps/server db:migrate
```

Jalankan smoke test Daytona secara manual setelah konfigurasi:

```powershell
bun run --cwd apps/server smoke:daytona
```

Di dashboard, pilih **Buat proyek** sebelum mengirim brief untuk memulai percakapan
standalone. Panel **Proyek** menampilkan file, unduhan ZIP, dan preview jika runtime
tersedia. Preview HTML menggunakan snapshot Daytona standar. Untuk React, Vue,
Svelte, dan Vanilla Vite, Daytona menyiapkan image dari
`apps/server/coding-frontend.Dockerfile`. Dengan key yang memiliki izin membaca
dan membuat snapshot bernama, Anda juga bisa menjalankan perintah berikut
dan mengisi `DAYTONA_FRONTEND_SNAPSHOT` dengan nama yang dihasilkan.

```powershell
bun run --cwd apps/server setup:frontend-snapshot
```

Jika Daytona menampilkan konfirmasi saat preview dibuka, pilih **I Understand, Continue**
di dalam panel.

Untuk pindah framework dalam percakapan yang sama, kirim `/migrate Vue + Vite`
atau stack tujuan lain. Periksa usulan stack, lalu kirim perintah konfirmasi yang
muncul di chat. Perubahan disimpan sebagai satu revisi setelah agent menyiapkan
file migrasi. Perubahan pada proyek selama menunggu konfirmasi membatalkan usulan.

Isi `PROJECT_R2_ENDPOINT`, `PROJECT_R2_BUCKET`, `PROJECT_R2_ACCESS_KEY_ID`, dan
`PROJECT_R2_SECRET_ACCESS_KEY` di konfigurasi server untuk menyimpan manifest
revisi di bucket R2 privat. Jika seluruh pengaturan R2 kosong, source revisi
terbaru disimpan di PostgreSQL.
Berikan izin list dan delete untuk bucket proyek agar server dapat membersihkan
manifest setelah percakapan dihapus.

## Memory dari aplikasi eksternal (REST API dan MCP)

Memory tiap agent bisa diakses aplikasi lain dengan API key per agent. Buat key di dashboard: pilih agent, buka Pengaturan, bagian **Koneksi eksternal (API dan MCP)**, beri nama, centang scope, lalu simpan key yang tampil sekali. Key disimpan server sebagai hash SHA-256 dan bisa dicabut kapan saja dari panel yang sama.

REST API (header `Authorization: Bearer <API_KEY>`):

```bash
curl http://localhost:3001/api/v1/memory -H "Authorization: Bearer <API_KEY>"
curl "http://localhost:3001/api/v1/memory?q=nada" -H "Authorization: Bearer <API_KEY>"
curl -X POST http://localhost:3001/api/v1/memory -H "Authorization: Bearer <API_KEY>" -H "Content-Type: application/json" -d "{\"content\":\"Pakai nada bahasa Indonesia yang formal.\"}"
curl http://localhost:3001/api/v1/memory/<ID> -H "Authorization: Bearer <API_KEY>"
curl -X DELETE http://localhost:3001/api/v1/memory/<ID> -H "Authorization: Bearer <API_KEY>"
```

Scope: `memory:read` (baca dan cari), `memory:write` (tambah), `memory:delete` (hapus).

MCP lewat HTTP memakai endpoint `POST http://localhost:3001/mcp` dengan header yang sama dan tool `memory_list`, `memory_search`, `memory_get`, `memory_add`, `memory_delete`. Klien lokal seperti Claude Desktop yang hanya mendukung stdio memakai bridge di `apps/mcp-server`:

```bash
KATAKU_API_URL=http://localhost:3001 KATAKU_API_KEY=<API_KEY> bun run apps/mcp-server/src/index.ts
```

Contoh konfigurasi klien dan perintah lengkap ada di panel Koneksi eksternal pada Pengaturan agent dan di halaman Dokumentasi bagian Memory.

## Struktur

```
apps/server     # auth, organizations, agents, llm, tools, skills, scheduler, memory, api keys, mcp, channels, db
apps/web        # dashboard React + Vite
apps/mcp-server # bridge MCP stdio ke endpoint MCP server (untuk klien lokal seperti Claude Desktop)
packages/shared-types
```
