# PRD: kataku.ai

Status: Draft v0.7 · Terakhir diperbarui: 27 Oktober 2026 · Owner: Aditya Bintang Fadila

kataku.ai (sebelumnya bernama kerja "Karsa") adalah proyek yang berdiri sendiri dan tidak terkait dengan QashierWise.

## 1. Ringkasan

kataku.ai adalah platform AI agent dengan dashboard chat mirip ChatGPT, diakses lewat browser. Di baliknya, setiap agent punya tools, skills, memory, dan channel sendiri (Telegram, WhatsApp, Discord), lengkap dengan identity dan permission masing-masing. Agent bisa diajak mengobrol dan diperintah lewat dashboard maupun channel eksternal, dan percakapannya berlanjut lintas keduanya. Untuk MVP, kataku.ai berjalan di cloud saja, dengan pilihan self-host atau layanan managed, dan mendukung multi-tenant (organisasi) sejak awal.

Referensi inspirasi: [Nakama](https://github.com/ahmadrosid/nakama), platform AI agent open source berbasis TypeScript/Bun, dan [Hermes Agent](https://github.com/nousresearch/hermes-agent), yang bisa diperintah lewat Telegram, Discord, Slack, WhatsApp, dan channel lain dari satu proses gateway.

## 2. Tujuan

- Pengguna bisa membuat beberapa agent, masing-masing dengan identity dan kemampuan berbeda.
- Pengguna bisa mengobrol dengan agent lewat dashboard chat yang familier di browser.
- Pengguna bisa mengobrol dan memerintah agent lewat channel eksternal (dimulai dari Telegram), dan percakapannya sama dengan yang ada di dashboard.
- Agent bisa mengirim pesan lebih dulu, misalnya pengingat terjadwal.
- Agent memakai tools, skills, dan memory yang terpisah dari agent lain.
- Provider LLM mudah diganti tanpa mengubah logic agent. Untuk MVP, biaya LLM memakai BYOK (pengguna memasang API key sendiri).
- Pengguna bisa bekerja sendiri atau dalam organisasi (tenant), dengan data antar-organisasi terisolasi sejak MVP.
- MVP mencakup empat jenis kegunaan agent: copywriting, analisis data dari laporan (misalnya laporan penjualan), generate media (gambar, video), dan koding. Detail tools dan bentuk output per kasus masih didiskusikan lebih lanjut (lihat bagian 12).

## 3. Di luar cakupan (untuk saat ini)

- Aplikasi desktop (Electron) dan mode lokal. Sebelumnya direncanakan masuk MVP, sekarang ditunda ke fase berikutnya.
- Channel WhatsApp dan Discord (fase 2).
- Marketplace skills.
- Semantic/vector search untuk memory.
- Menjual token AI / kuota LLM terkelola (harness dulu, monetisasi token menyusul).

## 4. Platform dan deployment

| Aspek | Keputusan |
| --- | --- |
| Backend | Bun + TypeScript, database Postgres |
| Dashboard | Web app di browser, bicara ke backend lewat API |
| Cloud | Bisa self-host dan managed, dari codebase yang sama |
| Autentikasi | Sign-up dengan Google, GitHub, atau email + password. Verifikasi email wajib untuk sign-up email, kecuali di self-host tanpa SMTP (verifikasi dinonaktifkan dan akun langsung aktif). Reset password via email hanya tersedia bila SMTP terkonfigurasi |
| Multi-tenant | Setiap pengguna berada dalam satu atau lebih organisasi (tenant); data terisolasi antar-organisasi (lihat 8.6) |

## 5. Fitur MVP (Fase 1)

| Modul | Cakupan |
| --- | --- |
| Akun | Sign-up dan login dengan Google, GitHub, atau email + password (verifikasi email wajib kecuali di self-host tanpa SMTP, tempat verifikasi dinonaktifkan; reset password via email hanya bila SMTP terkonfigurasi) |
| Organisasi (tenant) | Setiap akun punya organisasi; agent, channel, dan data lain berada di dalam satu organisasi dan terisolasi dari organisasi lain. Role organisasi hanya Owner dan Member. Anggota ditambahkan lewat undangan email (berlaku 1 hari) yang dikelola dan dapat dicabut dari dashboard. Agent bersifat privat milik anggota pembuatnya |
| Dashboard chat | Sidebar daftar agent, jendela chat, pindah antar-agent |
| Agent management | Buat, ubah, hapus agent: nama, avatar, system prompt/identity, konfigurasi model |
| Kasus penggunaan agent | Copywriting, analisis data/laporan, generate media (gambar, video), dan koding. Tools dan bentuk output per kasus belum difinalkan |
| Percakapan lintas surface | Satu percakapan per pengguna dan agent, bisa dilanjutkan dari dashboard maupun channel |
| Memory | Memory per agent: riwayat percakapan dan catatan yang disimpan |
| Tools dan LLM | Kerangka plugin tool (function calling), tool scheduler untuk tugas/pengingat terjadwal, dan LLM lewat BYOK |
| Skills | Instruksi/kemampuan tambahan yang bisa dipasang ke agent |
| Channel gateway | Chat dua arah lewat Telegram, dengan arsitektur adapter untuk channel lain |
| Pairing dan permission | Pengirim di channel harus diizinkan (lihat 8.2). Tiap agent punya kredensial dan izin sendiri untuk tools dan channel-nya |
| Slash commands | Perintah yang sama di dashboard dan channel, termasuk `/<nama-skill>` (lihat bagian 9) |
| Pesan proaktif | Agent mengirim pesan terjadwal ke home channel pengguna |

## 6. Fase 2 dan seterusnya

- Aplikasi desktop (Electron), termasuk mode lokal dengan sinkronisasi ke server pusat.
- Channel WhatsApp dan Discord.
- Skills sebagai library yang bisa dibagi antar-agent.
- Memory yang lebih pintar (vector/semantic search).
- Roles dan alur invite organisasi yang lebih lengkap, dan tingkatan izin pengguna di channel.
- Menjual token AI / kuota LLM terkelola sebagai alternatif BYOK.
- Slash commands tambahan.

## 7. Desain UI (dashboard)

Tiga area utama:

- **Sidebar kiri:** daftar agent, tombol "New agent", riwayat chat terbaru.
- **Chat tengah:** percakapan dengan chip yang menunjukkan tool yang dipakai dan pembaruan memory. Badge di header menunjukkan status channel.
- **Panel kanan (agent settings):** tools, skills, memory, channels, dan permissions milik agent yang sedang dipilih.

Layar yang masih perlu didesain: sign-up/login, membuat atau bergabung ke organisasi, buat/edit agent, connect channel beserta persetujuan pairing, dan halaman memory.

## 8. Arsitektur

```
Web dashboard (browser) ─┐
                         ├─> Backend server (Bun + TypeScript)
Channel eksternal ───────┘      ├─ Auth (Google, GitHub, email)
                                ├─ Organisasi (tenant, isolasi data)
                                ├─ Channel gateway (adapter per channel)
                                ├─ Agent engine (identity, routing)
                                ├─ Tools, skills, scheduler
                                └─ Memory store (Postgres)
                                      │
                                      └─> LLM provider (API eksternal, BYOK)
```

### 8.1 Abstraksi LLM provider

Agent engine memanggil LLM lewat satu interface `LLMProvider` dengan method `chat(messages, tools)`. Setiap provider (Anthropic, OpenAI, dan lainnya) punya adapter sendiri yang menerjemahkan format request/response ke bentuk generik. Provider dipilih per agent lewat `model_config` (misalnya `{ "provider": "anthropic", "model": "..." }`) dan diambil dari `ProviderRegistry`. API key pengguna (BYOK) disimpan terenkripsi per organisasi atau per agent.

### 8.2 Channel gateway dan otorisasi pengirim

Channel eksternal adalah antarmuka chat penuh. Setiap channel adalah adapter dengan interface yang sama: menerima pesan masuk dan mengirim balasan, dengan pesan dinormalisasi ke format internal.

Otorisasi pengirim mengikuti pola Hermes Agent:

- **Default-deny.** Pengirim yang belum diizinkan tidak dilayani.
- **Pairing sebagai jalur utama.** Pengirim tak dikenal yang mengirim DM ke bot menerima kode singkat sekali pakai (kedaluwarsa dan dibatasi jumlah percobaannya). Pemilik menyetujui kode itu dari dashboard, bukan lewat CLI seperti di Hermes.
- **Allowlist sebagai jalur opsional.** Pemilik bisa mengisi ID pengirim yang sudah dikenal langsung di pengaturan channel.
- **Identitas wajib tertaut ke akun.** Setiap pengirim yang diizinkan — lewat pairing maupun allowlist — wajib punya akun kataku.ai, dan identitas channel-nya (misalnya ID Telegram) tertaut ke akun tersebut; tidak ada pengirim channel anonim tanpa akun. Pengirim tanpa akun harus sign-up dan menautkan identitasnya lebih dulu sebelum pairing dapat disetujui atau entri allowlist diaktifkan. Tautan inilah yang membuat percakapan bisa berlanjut lintas dashboard dan channel.
- **Bisa dicabut.** Pemilik bisa mencabut izin kapan saja dari dashboard.
- **Otorisasi bukan izin aksi.** Tool dengan efek samping (misalnya mengirim pesan ke grup) meminta konfirmasi ya/tidak di chat sebelum dijalankan.

### 8.3 Percakapan lintas surface

Percakapan dimiliki oleh pasangan pengguna dan agent. Dashboard dan channel hanyalah surface; setiap pesan mencatat asalnya. Balasan dikirim ke surface tempat pesan terakhir masuk. Perintah `/new` memulai percakapan baru di semua surface.

### 8.4 Pesan proaktif

Agent punya tool scheduler untuk pengingat dan tugas terjadwal yang dibuat dengan bahasa natural. Hasilnya dikirim ke home channel pengguna, yang ditetapkan lewat `/sethome` atau pengaturan channel. Bot Telegram tidak bisa memulai chat dengan orang yang belum pernah menulis ke bot, dan alur pairing sudah mengharuskan pengguna mengirim DM lebih dulu.

### 8.5 Alur pesan lewat channel (contoh Telegram)

1. Pesan masuk ke bot Telegram, lalu diteruskan ke backend lewat webhook.
2. Backend memeriksa bahwa pengirim diizinkan dan menautkannya ke akun pengguna.
3. Backend memuat percakapan, identity, memory, serta tools dan skills agent.
4. Backend memanggil LLM beserta skema tools yang tersedia.
5. Jika LLM meminta tool, backend menjalankannya (dengan konfirmasi bila berisiko) dan mengirim hasilnya kembali ke LLM.
6. Jawaban akhir dikirim ke Telegram.
7. Percakapan dan fakta penting disimpan ke memory.

Dashboard dan channel eksternal adalah dua pintu masuk setara ke agent yang sama; bedanya hanya di langkah 1, 2, dan 6.

### 8.6 Multi-tenant (rekomendasi, menunggu konfirmasi)

- Setiap akun otomatis punya satu organisasi pribadi saat sign-up, dan bisa membuat atau bergabung ke organisasi lain nantinya.
- Semua tabel inti (`agents`, `channels`, `conversations`, `memory_entries`, `scheduled_tasks`, API key BYOK) membawa `organization_id`.
- Isolasi antar-tenant ditegakkan di level database memakai Postgres Row-Level Security berdasarkan `organization_id`, bukan hanya di kode aplikasi, supaya query yang salah tidak bisa bocor lintas tenant.
- Role di dalam organisasi untuk MVP hanya dua: **Owner** (pembuat organisasi; mengelola organisasi dan anggotanya, tetapi tidak otomatis bisa mengakses agent privat milik anggota lain) dan **Member** (diundang, akses sesuai yang diberikan). Tidak ada role Admin di antaranya.
- **Undangan anggota lewat email.** Owner mengundang anggota dengan alamat email dari dashboard. Undangan berisi tautan accept sekali pakai yang berlaku **1 hari** dan ditujukan hanya untuk email tersebut. Penerima yang sudah punya akun langsung bergabung setelah accept; yang belum punya akun harus sign-up lebih dulu dengan alamat email yang sama, lalu menerima undangan. Undangan yang kedaluwarsa atau dicabut tidak dapat digunakan. Owner dapat melihat daftar undangan yang masih pending dan mencabut (remove) undangan tersebut dari dashboard; tidak ada mekanisme pencabutan selain remove dari dashboard.
- **Agent privat per anggota.** Setiap agent dimiliki oleh anggota pembuatnya dan hanya terlihat serta bisa diakses oleh pemiliknya; agent tidak otomatis terlihat oleh Owner maupun Member lain dalam organisasi yang sama.
- BYOK disimpan per organisasi secara default, supaya satu tim bisa berbagi key, dengan opsi override per agent bila dibutuhkan nanti.

### 8.7 Tingkatan izin channel

Dua tingkat sejak MVP, mengikuti pemisahan admin/user di Hermes:

- **Owner:** pemilik agent di sisi channel. Boleh semua perintah, mengubah konfigurasi agent, menyetujui pairing, dan mengonfirmasi tool berisiko.
- **Member (channel):** pengirim lain yang disetujui lewat pairing dan wajib punya akun kataku.ai yang tertaut ke identitas channel-nya. Boleh chat dengan agent, tetapi hanya boleh menjalankan perintah yang diizinkan (selalu boleh `/help` dan `/whoami`). Tidak bisa mengubah konfigurasi. Percakapan dan memory-nya terpisah dari Owner.

Catatan: ini adalah izin di level channel (siapa boleh bicara dengan agent lewat Telegram), berbeda dari role organisasi di 8.6 (siapa mengelola apa di dalam tim). **Role organisasi tidak memberikan izin channel secara otomatis:** Member organisasi tidak otomatis menjadi Owner ataupun Member channel. Izin channel hanya diberikan secara terpisah lewat pairing/allowlist untuk agent tersebut, dan channel Owner ditetapkan secara eksplisit dari pemilik agent yang menghubungkan channel.

MVP hanya untuk DM. Hermes membedakan tingkat per scope (DM dan grup punya daftar admin sendiri), dan kataku.ai bisa mengikutinya saat dukungan grup ditambahkan di fase 2.

### 8.8 Bot Telegram dan agent (rekomendasi, menunggu konfirmasi)

Satu bot Telegram melayani satu agent. Hermes memakai pola yang sama: setiap agent menjalankan gateway sendiri dengan token bot sendiri, dan gateway kedua yang memakai token yang sama diblokir. Untuk kataku.ai:

- Satu token hanya boleh dipasang ke satu channel (unique constraint di database).
- Tiap agent punya identity Telegram sendiri (nama dan avatar bot), selaras dengan tujuan produk.
- Dashboard memandu pembuatan bot lewat BotFather: tempel token, validasi, selesai.
- Satu bot untuk banyak agent (router dengan perintah pemilih agent) ditunda sampai setelah MVP.

## 9. Slash commands

Perintah berlaku sama di dashboard dan channel.

| Fase | Perintah | Fungsi |
| --- | --- | --- |
| MVP | `/new` (alias `/reset`) | Mulai percakapan baru |
| MVP | `/stop` | Hentikan pekerjaan agent yang sedang berjalan |
| MVP | `/status` | Lihat agent, model, dan status channel |
| MVP | `/help` | Daftar perintah |
| MVP | `/retry` | Ulangi jawaban terakhir |
| MVP | `/skills` | Lihat skills yang terpasang pada agent |
| MVP | `/sethome` | Tetapkan channel tujuan pesan proaktif |
| MVP | `/<nama-skill>` | Jalankan skill tertentu langsung. Setiap skill yang terpasang otomatis menjadi perintah |
| MVP (usulan) | `/whoami` | Lihat tingkat akses sendiri di channel ini (terkait 8.7) |
| Nanti | `/undo`, `/model`, `/usage`, `/compress` | Lihat catatan di bawah |

Catatan: `/model` sebaiknya hanya berlaku untuk percakapan yang sedang berjalan dan tidak mengubah konfigurasi agent, supaya pengguna lain tidak terpengaruh. Mengirim pesan baru saat agent bekerja juga menginterupsi pekerjaannya.

Perintah skill: menu perintah di Telegram punya batas jumlah (Telegram menerima maksimal 100 perintah, dan Hermes memakai batas 60 supaya tetap andal), jadi kataku.ai cukup menampilkan sebagian di menu dan mengandalkan `/skills` untuk daftar lengkap. Semua perintah, termasuk perintah skill, harus melewati satu pintu pengecekan izin yang sama. Sebuah laporan keamanan di Hermes menunjukkan quick command bisa melewati pembatasan admin karena tidak lewat pengecekan yang sama dengan perintah terdaftar.

## 10. Model data (draft)

| Tabel | Kolom penting |
| --- | --- |
| `users` | id, email, name, password_hash (kosong untuk login Google/GitHub), email_verified_at, created_at |
| `auth_identities` | user_id, provider (google/github/email), provider_user_id |
| `organizations` | id, name, created_at |
| `organization_members` | id, organization_id, user_id, role (owner/member), created_at |
| `organization_invitations` | id, organization_id, email, role (member), token_hash, status (pending/accepted/revoked/expired), invited_by_user_id, expires_at (1 hari), created_at |
| `agents` | id, organization_id, owner_user_id (anggota pemilik; agent privat untuk pengguna ini), name, avatar, system_prompt, model_config |
| `tools` | id, name, json_schema, handler_type |
| `agent_tools` | agent_id, tool_id |
| `skills` | id, name, instructions |
| `agent_skills` | agent_id, skill_id |
| `channels` | id, organization_id, type, agent_id, credentials/config (token unik), is_home |
| `channel_users` | id, channel_id, user_id (wajib, NOT NULL — selalu tertaut ke akun kataku.ai), external_user_id, role (owner/member), status (pending/allowed/revoked), method (pairing/allowlist), code_hash, expires_at |
| `conversations` | id, organization_id, agent_id, user_id (selalu akun kataku.ai; pengirim channel dipetakan lewat `channel_users`) |
| `messages` | id, conversation_id, role, content, source (dashboard/telegram), created_at |
| `memory_entries` | id, organization_id, agent_id, user_id, content, created_at |
| `scheduled_tasks` | id, organization_id, agent_id, user_id, schedule, prompt, deliver_to |
| `llm_credentials` | id, organization_id, agent_id (nullable), provider, encrypted_key |

## 11. Tech stack dan struktur repo

- Runtime dan bahasa: Bun + TypeScript
- Database: Postgres, dengan Row-Level Security untuk isolasi tenant
- Dashboard: web app (framework belum ditentukan)
- Linting: Biome

```
kataku/
├── apps/
│   ├── server/     # auth, organizations, agents, llm, tools, skills, scheduler, memory, channels, db
│   └── web/        # dashboard, web app
├── packages/
│   └── shared-types/   # tipe bersama server dan web
├── docs/
├── package.json    # workspaces: apps/*, packages/*
└── biome.jsonc
```

## 12. Keputusan dan pertanyaan terbuka

Keputusan yang sudah diambil: nama produk kataku.ai; MVP fokus cloud saja (self-host dan managed), aplikasi desktop ditunda; multi-tenant (organisasi) masuk MVP; percakapan berlanjut lintas dashboard dan channel; agent boleh mengirim pesan lebih dulu; WhatsApp dan Discord di fase 2; Postgres; sign-up dengan Google, GitHub, atau email + password dengan verifikasi email; pairing sebagai jalur utama dengan allowlist opsional untuk channel; daftar slash commands MVP termasuk `/<nama-skill>`; LLM memakai BYOK, jual token AI ditunda; MVP mencakup empat kasus penggunaan agent (copywriting, analisis data, media, koding); role organisasi hanya Owner dan Member, tanpa Admin; agent bersifat privat milik anggota pembuatnya; role organisasi tidak otomatis memberikan izin atau role channel; member channel wajib punya akun kataku.ai yang tertaut ke identitas channel-nya; di self-host tanpa SMTP, verifikasi email dinonaktifkan dan akun langsung aktif (reset password via email hanya bila SMTP terkonfigurasi); anggota organisasi diundang lewat email dengan tautan accept sekali pakai yang berlaku 1 hari, dan undangan yang masih pending dapat dicabut hanya dengan remove dari dashboard.

Ditahan untuk dibahas lebih lanjut (belum masuk dokumen ini secara detail):

- Bentuk output/deliverable tiap kasus penggunaan agent (file, teks, gambar, dsb.) dan cara pengirimannya ke chat.
- Desain sandbox eksekusi untuk agent koding dan analisis data, termasuk isolasi di layanan managed.

Rekomendasi menunggu konfirmasi:

- Isolasi tenant lewat Postgres Row-Level Security berbasis `organization_id` (dengan organisasi pribadi otomatis saat sign-up di 8.6).
- Satu bot Telegram untuk satu agent (8.8).

Pertanyaan terbuka: — (belum ada)