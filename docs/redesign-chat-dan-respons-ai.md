# Redesign chat dan respons AI

## What & Why
Redesign panel chat dan respons AI agent mengikuti bentuk dan perilaku komponen AI di https://www.shadcn.io/ui/solid/ui-sdk/ (halaman tiap komponen: tambahkan slug, mis. `/tool`, `/reasoning`, `/message-scroller`). Pengguna memilih cakupan **UI beserta data backend**: server juga harus menghasilkan data nyata yang dibutuhkan komponen.

26 komponen: artifact, attachment, canvas, chain-of-thought, checkpoint, commit, confirmation, context, file tree, marker, message branch, message scroller, model selector, plan, prompt input, queue, reasoning, sandbox run, sources, stack trace, subagent, task, terminal, tool, trace, web preview.

## Keputusan yang mengikat
- Referensi memakai Solid dan Tailwind. Buat ulang di React 19 yang sudah ada dengan CSS biasa dan token `DESIGN.md`; jangan tambah Solid atau Tailwind. Perbarui `DESIGN.md` untuk pola komponen baru.
- Pengguna memilih **antislop mode "during"** untuk pekerjaan ini: terapkan selama pengerjaan dan jalankan Delivery Gate di akhir.
- Tidak ada data karangan atau kontrol mati di chat. Komponen hanya muncul bila datanya nyata (mis. teks reasoning hanya bila provider mengirimnya, kapasitas context hanya bila diketahui, angka estimasi diberi label).
- Canvas adalah tampilan graf satu run (agent, langkah tool, subagent) yang bisa digeser dan di-zoom, bukan editor workflow.
- Versi jawaban dan checkpoint bersifat non-destruktif: riwayat lama tetap tersimpan. Memulihkan checkpoint hanya memundurkan percakapan, bukan file workspace atau aksi yang sudah dijalankan, dan UI harus menyatakannya.
- Sandbox run menampilkan eksekusi yang sudah didukung workspace coding; jangan membuat runtime eksekusi kode baru.

## Done looks like
- Panel chat punya scroller yang menempatkan pertanyaan baru dekat atas, mengikuti jawaban yang sedang ditulis, dan menyediakan tombol ke pesan terbaru.
- Composer mengikuti prompt input: textarea, chip lampiran, pemilih model dan reasoning, indikator context, dan tombol kirim yang berubah menjadi berhenti.
- Respons agent menampilkan reasoning, pemanggilan tool, chain of thought, task, trace, subagent, terminal, stack trace, sandbox run, dan konfirmasi dengan status berjalan, selesai, gagal, atau ditolak.
- Hasil kerja tampil sebagai artifact, sumber, file tree, kartu commit, web preview, dan canvas.
- Plan dan queue diperbarui langsung saat agent bekerja. Pengguna bisa berpindah antar versi jawaban dan memulihkan checkpoint.
- Semua data di atas tetap ada setelah halaman dimuat ulang, baik pada jalur chat biasa maupun jalur agent persisten.
- Halaman galeri khusus development menampilkan ke-26 komponen beserta state-nya dengan label "data contoh".
- Tampilan tetap layak di desktop dan ponsel (mulai 320px), bisa dipakai dengan keyboard, dan lolos kontras AA.

## Out of scope
- Redesign landing, auth, dokumentasi, sidebar, dan pengaturan (bagian dari Task #2).
- Editor workflow drag-and-connect, provider LLM baru, jenis upload file baru.
- Perubahan tampilan pesan di Telegram.

## Steps
1. **Fondasi komponen** — Bangun komponen chat sebagai modul terpisah dari `App.tsx` dan CSS global, dengan primitif bersama (baris trace, collapsible, blok kode, kartu) dan halaman galeri development.
2. **Data aktivitas di server** — Kirim dan simpan data terstruktur untuk reasoning, detail tool (argumen, output, status, durasi), sumber dari pencarian dan pembacaan web, error beserta stack trace, pemakaian context, dan commit. Gunakan event stream yang sudah ada pada kedua jalur eksekusi, di mode Plan dan Agent, dengan penyensoran secret dan isolasi tenant seperti data coding saat ini.
3. **Plan, queue, dan subagent** — Beri agent cara menyatakan dan memperbarui rencana serta daftar tugas. Rekam setiap delegasi ke agent lain sebagai run subagent dengan langkah dan hasilnya.
4. **Versi dan checkpoint** — Simpan percakapan sebagai pohon versi agar retry dan edit prompt menghasilkan cabang, dengan penanda checkpoint yang bisa dipulihkan. Konteks yang dikirim ke model, ringkasan context, dan channel Telegram hanya boleh memakai cabang aktif; data lama harus tetap terbaca setelah migrasi.
5. **Scroller, composer, dan penanda** — Terapkan message scroller, prompt input, attachment, model selector, context, marker, checkpoint, dan message branch pada chat nyata tanpa kehilangan fungsi composer yang ada (slash command, referensi artifact, GitHub, mode, skill).
6. **Respons dan hasil kerja** — Ganti tampilan aktivitas, approval, terminal, diff, dan artifact yang lama dengan 26 komponen baru yang tersambung ke data nyata. Untuk web preview, jangan tampilkan navigasi atau console yang tidak bisa berfungsi pada frame lintas origin.
7. **Verifikasi** — Tambah tes untuk perilaku server baru (event, cabang, checkpoint, isolasi tenant), jalankan tes, typecheck, dan build, lalu klik tiap kontrol pada ukuran desktop dan ponsel. Laporkan komponen mana yang belum bisa diuji dengan data nyata karena memerlukan API key LLM atau Daytona.

## Relevant files
- `DESIGN.md`
- `.agents/skills/antislop/SKILL.md`
- `apps/web/src/App.tsx:412-725`
- `apps/web/src/App.tsx:2084-2735`
- `apps/web/src/ChatActivity.tsx`
- `apps/web/src/ChatArtifacts.tsx`
- `apps/web/src/CodingLive.tsx`
- `apps/web/src/chatTranscript.ts`
- `apps/web/src/styles.css`
- `apps/server/src/engine.ts`
- `apps/server/src/llm.ts`
- `apps/server/src/index.ts:880-1200`
- `apps/server/src/coding/live.ts`
- `apps/server/src/coding/tools.ts`
- `apps/server/src/coding/project-routes.ts:200-240`
- `apps/server/src/agent-runtime/worker.ts`
- `apps/server/migrations/016_persistent_agent.sql`
- `packages/shared-types/src/index.ts`
