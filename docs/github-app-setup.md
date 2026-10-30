# Setup GitHub App untuk "Tambah dari GitHub"

> **Tanggal:** 2026-10-30
> **TL;DR:** Daftarkan satu GitHub App, isi tiga variabel env, jalankan migrasi `005`. Setelah itu menu **+ → Tambah dari GitHub** aktif.

## 1. Daftarkan GitHub App

GitHub → Settings → Developer settings → GitHub Apps → New GitHub App.

| Kolom | Isi |
|---|---|
| Callback URL | `{PUBLIC_URL}/api/github/callback` (lokal: `http://localhost:3001/api/github/callback`). Kalau login GitHub dipakai juga, tambahkan `{PUBLIC_URL}/api/auth/oauth/github/callback` sebagai URL kedua. |
| Expire user authorization tokens | **Aktif** (bawaan). Server memperbarui token otomatis lewat refresh token. |
| Request user authorization (OAuth) during installation | Boleh dibiarkan mati. |
| Webhook | Opsional. Kalau dipakai: `{PUBLIC_URL}/webhooks/github` dan isi `GITHUB_WEBHOOK_SECRET`. |
| Where can this app be installed | Any account, kalau repositori ada di akun atau organisasi lain. |

Permissions (Repository permissions):

| Permission | Level | Alasan |
|---|---|---|
| Contents | **Read and write** | Clone dan push. Pilih *Read-only* kalau agent tidak boleh push. |
| Metadata | Read-only | Wajib, otomatis. |

Jangan minta permission lain. Pull request, issues, dan workflows bisa ditambah nanti kalau fiturnya ada.

## 2. Isi env

Di `apps/server/.env`:

```
GITHUB_CLIENT_ID=...      # halaman app → Client ID
GITHUB_CLIENT_SECRET=...  # Generate a new client secret
GITHUB_APP_SLUG=...       # bagian akhir https://github.com/apps/<slug>
```

`PUBLIC_URL` harus URL yang bisa dijangkau browser dan sama dengan callback di langkah 1.

## 3. Migrasi database

```
bun run --cwd apps/server db:migrate
```

Migrasi `005_github_connections.sql` membuat tabel `github_connections`. Token disimpan terenkripsi (AES-256-GCM, `ENCRYPTION_KEY`).

## 4. Pakai

1. Aktifkan **Coding tools** di pengaturan agent.
2. Menu **+ → Tambah dari GitHub → Hubungkan GitHub**, setujui di popup.
3. Klik **Atur repositori** untuk memasang app di repositori yang boleh diakses. Hanya repositori itu yang muncul di daftar.
4. Pilih repositori dan branch. Agent meng-clone ke sandbox Daytona, mengedit (tiap edit perlu persetujuan), `git_commit`, lalu `git_push`.

## Batas dan keamanan

- **Push selalu menunggu persetujuan.** Kartu persetujuan menampilkan `git push origin HEAD:<branch>`. Agent diminta memakai branch baru `kataku/<topik>`, bukan branch utama.
- Token GitHub tidak pernah masuk ke sandbox sebagai file, ke `.git/config`, ke log, atau ke prompt LLM. Saat push, token dikirim lewat env var untuk satu perintah.
- Token hanya dipakai untuk URL `https://github.com/<owner>/<repo>`. Host lain di-clone tanpa kredensial.
- Hak push pengguna = irisan permission GitHub App dan hak akun pengguna di repositori itu.
- Jaringan sandbox diblokir setelah setup. Saat push, jaringan dibuka sementara lalu dikunci lagi.
- Putuskan koneksi dari panel (**Putuskan**): server mencabut otorisasi di GitHub dan menghapus token.
