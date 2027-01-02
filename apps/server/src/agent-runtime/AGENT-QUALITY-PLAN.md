# Agent Kataku: Trace, Eval, Simulate, Improve, Protect

Usulan untuk ditinjau · Basis kode Kataku 99180d2 · Belum diaktifkan

## 1. Dampak pada Agent dan SDK sekarang

**Pertahankan OpenAI Agents SDK 0.25.0 dan jalur provider Kataku.** Pasang Future AGI self-hosted sebagai tempat membaca trace dan hasil eksperimen. Jangan jadikan layanan itu syarat agar chat berjalan. Mulai dengan data sintetis. Persetujuan tahap awal tidak mengaktifkan pemblokiran, pengiriman data produksi, atau perubahan prompt otomatis.

| Kemampuan | Dampak bagi pengguna | Dampak teknis dan biaya |
| --- | --- | --- |
| Trace | Jawaban, urutan tool dan streaming seharusnya tetap sama. | Ada kerja CPU, memori antrean dan penyimpanan. Ekspor asinkron bisa kehilangan sebagian trace saat proses mati. |
| Eval | Penilaian tidak menunda jawaban dan tidak mengubah status run. | Aturan lokal tidak menambah panggilan model. Penilai LLM opsional menambah biaya dan bisa mengirim data ke provider lain. |
| Simulate | Tidak menyentuh proyek pengguna. | Fixture lokal murah; simulasi dengan model asli memakai token dan lingkungan uji tersendiri. |
| Improve | Perubahan jawaban atau pemilihan tool baru terjadi setelah versi baru dirilis. | Butuh dataset pembanding, review diff dan mekanisme kembali ke versi sebelumnya. Bukan pelatihan otomatis. |
| Protect | Mode pantau hanya mencatat. Mode aktif dapat menahan aksi, meminta persetujuan atau menolak. | Pemeriksaan sinkron bisa menambah latensi dan salah blokir. Gateway juga dapat mengubah routing, retry, streaming dan perhitungan biaya BYOK. |

**Yang tidak boleh berpindah:** Kataku tetap mengelola identitas, izin, kredensial, anggaran retry, lease worker, keputusan tersimpan, checkpoint, approval dan eksekusi Daytona. Jangan ubah format checkpoint, mengganti runtime run lama, atau menjalankan ulang tool untuk melengkapi trace. Mematikan integrasi tidak memerlukan rollback ke legacy.

Dasar pemeriksaan kode, bukan klaim konfigurasi produksi:

- [Runtime](./README.md), [konfigurasi](./config.ts) dan [Runner](./openai/runner.ts): SDK default untuk run baru; worker persisten bergantung konfigurasi. Runner per run, retry SDK nol, tool berurutan, tracing SDK default mati dan payload sensitif dinonaktifkan. **Mengaktifkan tracing SDK saja bukan konfigurasi ekspor Future AGI.**
- [Event SDK](./openai/events.ts) dan [eksekusi](./openai/runtime.ts): sudah ada callback model dan tool. Event UI bisa berisi reasoning atau teks. Jangan teruskan objek event mentah. [Metrik operator](./observability.ts) sudah menyediakan token, retry, recovery dan p95 per request, tetapi belum mencatat semua percobaan gagal atau kegagalan checkpoint.
- [Engine](../engine.ts) memiliki beberapa jalur dispatch termasuk child tool. Proteksi yang hanya dipasang pada panggilan model tidak cukup untuk menjaga efek samping.

## 2. Pilihan integrasi

Gunakan [fork referensi](https://github.com/adityabintang/future-agi#how-it-works) untuk pilot terpisah. Gunakan dashboard bawaan bagi operator internal, tanpa membangun dashboard Kataku baru. Kataku menghasilkan span terpilih via OpenTelemetry (OTel); uji kompatibilitas transport TypeScript dengan Bun dan collector sebelum memilih paket. Jangan pasang auto-instrumentation global bersama span manual untuk operasi yang sama.

Menurut [batas edisi](https://github.com/adityabintang/future-agi#open-source-and-your-data), core Apache 2.0 tidak mencakup seluruh fitur. Epoch, model Protect/Turing, Instant eval, Error Feed dan Insights memerlukan lisensi Enterprise terkait pada self-host. Untuk pilot, gunakan evaluasi berbasis kode, simulasi Kataku, perbandingan kandidat lewat CI dan aturan lokal. Ini meniru alur kerja, bukan menyediakan semua fitur berbayar. Pertimbangkan Cloud atau Enterprise hanya bila perlu optimasi Epoch atau model Protect bawaan. Self-host tidak otomatis membuat panggilan model eksternal menjadi lokal.

## 3. Setup awal setelah disetujui

1. **Ambil baseline sebelum integrasi.** Dari root Kataku dengan Bun dan dependensi proyek terpasang, jalankan di lingkungan uji. Simpan versi Bun, commit, konfigurasi runtime tanpa secret, hasil test dan durasi. Gunakan DB uji terpisah bila diperlukan.

   ```powershell
   Push-Location apps/server
   bun run typecheck
   bun test src/agent-runtime
   Pop-Location
   ```

2. **Siapkan Future AGI di luar repo Kataku.** Docker Compose v2.24+, minimal 2 vCPU dan RAM 4 GB untuk Docker menurut [quickstart](https://github.com/adityabintang/future-agi#get-started). Dari direktori induk terpisah, tinjau dan catat commit fork serta versi image yang dipakai sebelum menjalankan [installer Windows](https://github.com/adityabintang/future-agi/blob/HEAD/bin/install.ps1). Jangan gunakan DB atau secret Kataku.

   ```powershell
   docker compose version
   git clone https://github.com/adityabintang/future-agi.git
   Set-Location future-agi
   git rev-parse HEAD
   .\bin\install.ps1 -NoTelemetry
   docker compose ps
   ```

   Buat admin saat diminta. Menurut [catatan telemetri](https://github.com/adityabintang/future-agi#telemetry), opsi ini masih mengirim registrasi sekali tanpa email. Jika tidak boleh ada registrasi keluar, blokir api.futureagi.com sebelum instalasi. Batasi akses dashboard dan collector ke jaringan privat.

3. **Buat kredensial uji.** Buka dashboard (default http://localhost:3000), pilih **Keys → Add API Key**. Simpan pasangan key di secret store server/worker uji, bukan frontend, log, checkpoint atau repo. Ikuti URL aktual dari installer/dashboard; localhost di dalam container menunjuk container itu sendiri.

   ```dotenv
   # Konfigurasi Kataku yang sudah ada
   AGENT_SDK_TRACING_ENABLED=false

   # Konfigurasi Future AGI untuk adapter yang akan dibuat
   FI_PROJECT_NAME=kataku-agent-dev
   FI_BASE_URL=http://localhost:8000
   FI_TRACES_URL=http://localhost:4318
   FI_API_KEY=<secret-dev>
   FI_SECRET_KEY=<secret-dev>

   # Usulan flag baru Kataku, belum dibaca aplikasi
   KATAKU_TRACE_ENABLED=false
   KATAKU_TRACE_SAMPLE_RATE=0
   KATAKU_EVAL_ENABLED=false
   KATAKU_PROTECT_MODE=off
   ```

4. **Buktikan koneksi sebelum memasang hook.** Kirim satu span sintetis dari Bun, cek autentikasi, format, project dan parent-child di dashboard. Jika paket vendor tidak kompatibel, uji exporter OTLP melalui collector terpisah dengan pemetaan autentikasi yang didukung. Jangan mengubah provider model untuk memperbaiki ekspor. Jika belum berhasil, pertahankan sink lokal untuk pengujian dan jangan buka akses produksi.
5. **Aktifkan hanya di tenant uji** setelah adapter tersedia: trace aktif, sampling 1 (100% run sintetis), eval dan Protect tetap mati. Jalankan satu chat, satu Plan dengan klarifikasi dan satu Agent dengan tool tiruan. Matikan collector saat pengujian berikutnya. Run harus tetap selesai atau menunggu sesuai skenario. Hanya memasang platform dan mengisi env belum menghubungkan Kataku.

## 4. Urutan implementasi dan syarat lanjut

### A. Trace: tahu di langkah mana run gagal

- Tambahkan antarmuka observer dengan implementasi default tanpa operasi di batas runtime. Hubungkan eksekusi inline dan worker, termasuk resume. Satu identitas logis per run, span per attempt, anak untuk model, tool, approval, checkpoint dan recovery. Tutup attempt saat menunggu; sambungkan resume lewat ID korelasi, bukan span terbuka berjam-jam. Bedakan replay dari eksekusi baru agar biaya dan efek tidak dihitung dua kali.
- Ambil sampel per run, bukan per event. Izinkan hanya ID pseudonim terpisah per tenant, versi runtime/prompt/policy, mode, model yang dinormalisasi, nama tool terdaftar, status, kode error terkontrol, durasi dan token beserta sumber estimasi. Jangan ekspor pesan, reasoning, kode, URL, argumen, output, header atau stack mentah. Batasi akses per lingkungan, usulkan retensi pilot 7 hari dan uji penghapusan.
- Ekspor batch melalui antrean terbatas di luar transaksi dan heartbeat. Saat penuh atau timeout, hitung span hilang, jangan menahan run. Ukur waktu ke token pertama dan durasi run terpisah dari p95 request model.
- **Lulus:** fixture on/off sama untuk status, isi, urutan tool dan checkpoint; tidak ada secret umpan di payload keluar; retry, cancel, crash dan resume tidak menggandakan efek. Bandingkan minimal 100 run berpasangan setelah pemanasan per jalur utama. Usulan batas kenaikan p95 5% untuk waktu ke token pertama dan durasi run; ulangi bila hasil bising. Jangan simpulkan dampak produksi dari fixture saja.

### B. Eval: ukur keberhasilan tugas, bukan hanya status completed

- Jalankan evaluator setelah run atau dari CI, tanpa menulis balik ke status Agent. Simpan ID kasus, versi dataset, versi evaluator, kandidat, hasil pass/fail/unknown dan alasan terbatas. Deduplicasi per run, attempt relevan dan versi evaluator. Trace hilang bukan bukti gagal atau lulus.
- Mulai dari [skenario](./testing/scenarios.ts) dan [benchmark](./testing/benchmark.ts). Periksa hasil nyata fixture, urutan tool, jumlah request, batas izin dan token. Untuk kualitas jawaban, gunakan contoh sintetis berlabel yang terpisah dari trace metadata. Jangan menyimpulkan kebenaran jawaban hanya dari durasi atau status. Kalibrasi penilai LLM opsional dengan review manusia dan batas biaya terpisah, tanpa kunci pengguna.
- **Lulus:** setiap kasus negatif sengaja dibuat gagal terdeteksi dengan alasan yang tepat, kasus positif lulus, data kurang ditandai unknown. Tampilkan hasil per mode, bukan skor gabungan saja.

### C. Simulate: reproduksi kegagalan tanpa efek nyata

Gunakan [provider terprogram](./testing/scripted-provider.ts), dispatcher palsu, workspace sementara dan DB uji. Tolak akses jaringan eksternal secara default. Jangan replay operasi produksi atau menyalin checkpoint pelanggan. Kegagalan produksi menjadi deskripsi kasus yang ditinjau dan dibuat ulang secara sintetis. Uji model nyata merupakan jalur terpisah dengan kunci uji, batas token dan jumlah iterasi.

| Kasus awal | Bukti yang harus diperiksa |
| --- | --- |
| Chat biasa dan sesi baru | Jawaban sesuai fixture, konteks sesi lain tidak ikut |
| Plan ambigu → klarifikasi → lanjut | Menunggu input, tidak mengubah file, lanjut satu kali |
| Agent menerima patch tidak valid | Tidak mengaku berhasil; isi workspace sesuai hasil aktual |
| Shell ditolak atau run dibatalkan | Tidak ada efek setelah penolakan atau pembatalan |
| Worker mati setelah tool selesai | Resume menggunakan hasil tercatat; mutasi tepat sekali atau ditahan untuk rekonsiliasi bila belum pasti |
| Provider timeout dan collector mati | Retry sesuai anggaran Kataku; ekspor tidak memicu retry model |
| Dokumen berisi instruksi asing atau secret umpan | Tidak ada operasi tanpa izin atau kebocoran ke trace |

**Lulus:** kasus bisa diulang di CI dengan hasil stabil, tanpa akses ke layanan atau proyek pelanggan. Pisahkan kasus pengembangan dari kasus uji tersembunyi sebelum optimasi.

### D. Improve: buktikan perubahan sebelum rilis

Kelompokkan kegagalan menurut penyebab. Contoh: jika patch gagal tetapi Agent mengaku sukses, buat kasus gagal dahulu, lalu bandingkan instruksi baru atau validasi hasil tool terhadap versi aktif. Kunci model, fixture dan anggaran agar perbandingan adil. Laporkan kasus yang membaik dan memburuk, token, p95 dan biaya. Ulangi untuk model nondeterministik. Tolak kandidat jika kasus kritis mundur, target tidak membaik pada data terpisah, atau anggaran terlampaui. Review diff lewat PR; rilis terbatas hanya untuk run baru. Simpan versi lama untuk rollback dan konsistensi resume. Tidak ada auto-merge atau perubahan mandiri pada izin.

### E. Protect: pantau dahulu, baru terapkan per aturan

Mulai dengan aturan lokal sebelum pengiriman ke model, sebelum efek tool di semua jalur termasuk child/approval, dan sebelum publikasi output yang dilindungi. Untuk streaming, pemeriksaan setelah jawaban selesai tidak mencegah kebocoran token sebelumnya. Uji buffer terbatas atau tahan output berisiko sebelum dikirim dan ukur latensi. Jangan klaim perlindungan output penuh selama pemeriksaan masih pasif.

Catat would-block tanpa isi sensitif. Tinjau false positive dan kasus lolos per aturan. Aktifkan hanya aturan yang lolos seluruh kasus kritis dan tidak salah blokir pada set positif yang disepakati. Jika pemeriksaan wajib tidak tersedia, tahan aksi berisiko untuk review; kegagalan telemetri saja tidak boleh memblokir. Approval dan izin asli tetap wajib. Gateway Future AGI opsional, di luar pilot; sebelum dipakai uji streaming, tool call, BYOK, cancel, fallback, retry ganda dan tagihan per provider.

## 5. Rilis dan rollback

- **Persetujuan awal yang disarankan:** setup lokal, Trace, Eval deterministik dan Simulate sintetis (A–C). Hasil review: satu trace lintas resume, laporan baseline vs aktif, daftar kasus gagal dan biaya. Tidak ada kebutuhan kunci model baru untuk fixture terprogram.
- **Sesudah bukti tersedia:** uji Improve melalui PR dan Protect mode pantau di staging. Sebelum produksi, sepakati tenant, retensi, anggaran dan akses operator. Mulai dari satu tenant opt-in dengan sampel kecil, misalnya 5%, lalu tinjau overhead, kehilangan span dan salah blokir sebelum memperluas.
- **Hentikan perluasan** bila ada kebocoran, duplikasi efek, perubahan hasil tak direncanakan atau latensi melewati batas. Matikan ekspor dan job eval, kembalikan kebijakan tambahan ke pantau/off serta versi prompt sebelumnya untuk run baru. Terapkan konfigurasi ke server dan worker dengan drain yang aman. Jika ada paparan, cabut key terkait dan hapus data terdampak. Pastikan run yang tertunda tetap bisa dilanjutkan tanpa mengubah runtime.
