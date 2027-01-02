# Pilot Agent Quality

Setelah migrasi 028, gunakan **Pengaturan → Kualitas agent** di dashboard. Trace, persentase sampling, evaluasi otomatis dan mode Protect disimpan per agent. Nilai server untuk empat opsi ini hanya menjadi default sebelum penyimpanan pertama. Perubahan dari dashboard berlaku mulai eksekusi berikutnya tanpa restart. Kredensial, batas organisasi sintetis dan daftar aturan Protect tetap dikelola server. CLI simulator memakai opsi CLI dan konfigurasi proses sendiri.

Evaluasi run dashboard tersedia otomatis melalui panel Kualitas agent setelah migrasi 027 dan 028 diterapkan. Server atau worker memeriksa run dashboard terminal dalam 24 jam terakhir setiap dua detik, menyimpan hasil PostgreSQL sekali per run, versi checkpoint dan evaluator. GET /api/agent-quality/evaluations memakai autentikasi dan organisasi aktif, mengembalikan hingga 100 hasil milik pengguna. Belum ada panel hasil evaluasi di UI. Status eksekusi, konsistensi tool dan kebenaran tugas dipisahkan. Kebenaran tugas tanpa pembanding tetap unknown. Tidak ada panggilan LLM judge.

Lihat [skenario testing development lokal](./TESTING.md) untuk urutan terminal server, web, worker, simulator, collector dan hasil yang perlu diperiksa.

Jalankan dari `apps/server` memakai Bun. Simulator hanya menerima kasus sintetis yang ada di katalog. Tidak ada instalasi Future AGI, migrasi PostgreSQL, pemanggilan model berbayar atau perubahan izin.

## Uji lokal

```sh
bun run quality --path inline --trace --eval
bun run quality --path worker --trace --eval
bun run quality --held --eval
bun run quality --case plan --spans
bun run quality --case crash --path worker --pause-ms 1000 --spans
bun run quality --case chat --timeout --eval
bun run quality --case chat --path worker --paired --repeat 120
bun test src/agent-runtime
bun run typecheck
```

- Tanpa `--case`, semua kasus pengembangan berjalan. Pilih `chat`, `new-chat`, `plan`, `invalid-patch`, `false-success`, `missing`, `deny`, `cancel`, `crash`, `timeout`, `collector-down` atau `document`. Opsi `--held` memilih set terpisah `held-chat` dan `held-false`. Simpan set ini untuk validasi. Keduanya terlihat di kode.
- SDK menjalankan provider terprogram dan dispatcher tiruan. Setiap kasus mendapat direktori baru, file awal berisi `initial` dan ledger SQLite privat. Perintah shell, proyek pelanggan, checkpoint eksternal, kredensial BYOK, Daytona dan antrean PostgreSQL tidak digunakan. Fetch dibatasi pada ekspor eksplisit. Ini bukan isolasi OS untuk kode asing.
- `inline` menjalankan runtime di proses CLI. `worker` memakai thread Bun dengan SDK yang sama. Pada `crash`, CLI menghentikan thread setelah receipt tersimpan dan memulai thread pengganti dengan ledger yang sama. Inline menyimulasikan kehilangan lease. Harapkan satu mutasi, satu replay dan dua request asli. Span dari proses yang mati dapat kehilangan induk. Durasi kasus ini menjumlahkan waktu aktif kedua attempt tanpa waktu untuk menyalakan ulang thread.
- `--pause-ms` menunggu 0–60000 ms setelah tool. `--timeout` menyisipkan satu kegagalan awal. Simulator memakai klasifikasi Kataku dan satu kesempatan retry tanpa backoff. Kasus `deny` mengembalikan penolakan tiruan. Uji UI approval, lease dan anggaran retry persisten tetap perlu lingkungan staging.
- `--trace` menyimpan span di memori. `--spans` mencetak span tersaring. `--eval` atau `KATAKU_EVAL_ENABLED=true` menghitung skor setelah run dan melaporkan total kumulatif per mode dari `kataku-aq-scores-v1.sqlite` di direktori temp OS. `--reset` menghapus tabel skor simulator sebelum menjalankan kasus baru. Workspace selalu dibersihkan. Jawaban fixture terlihat di stdout saja. Label yang diharapkan untuk `false-success` dan `held-false` adalah fail dengan alasan `false_success`. Kasus `missing` menghasilkan unknown. Ketidaksesuaian label menghasilkan exit code 1.
- `--paired` melakukan empat pasangan pemanasan, bergantian urutan Trace mati/aktif, lalu membandingkan jawaban, status, tool, request, token, file, mutasi dan jumlah checkpoint. `--repeat` menerima 1–1000. Lihat p95 waktu ke teks pertama, durasi runtime dan durasi request model dalam ms. Usulan ambang kenaikan 5% berlaku terpisah pada dua metrik pertama. Jalankan Chat, Plan dan invalid-patch masing-masing minimal 100 pasangan per jalur. Collector tidak diperlukan. Ulangi jika hasil bising dan tahan perluasan jika ada regresi. Data lokal tidak mengukur SLA produksi.

## Ekspor ke VPS

Gunakan FI_BASE_URL untuk API manajemen, FI_TRACES_URL untuk collector dan FI_PROJECT_NAME untuk proyek Observe. FI_API_KEY dan FI_SECRET_KEY tetap di secret store atau .env lokal. Lihat [SDK](https://docs.futureagi.com/docs/sdk) dan [OTLP/HTTP](https://docs.futureagi.com/docs/api/observability/otlp-ingestion). Adapter mengirim JSON OTLP langsung agar atribut dipilih sebelum antrean. Tidak ada auto-instrumentation.

Pada workstation, tambahkan `-L 127.0.0.1:4318:localhost:4318` ke tunnel SSH privat yang sudah dipakai. Dashboard menggunakan 3000, API menggunakan 8000. Collector menerima origin loopback atau path lengkap /v1/traces. Tidak ada fallback ke cloud. Hanya gunakan key uji.

```sh
bun run quality --case chat --collector
bun run quality --case plan --path worker --collector
bun run quality --case document --path worker --collector
```

Periksa accepted, dropped, rejected dan traceId. Cari traceId di Observe. Untuk Plan periksa dua attempt dengan ID sama. Cari penanda umpan dan isi dokumen di semua atribut termasuk error. Kasus collector-down selalu menggunakan kegagalan lokal. Antrean maksimum 512 span, batch 64, timeout 2 detik, tanpa retry ekspor. Penghitung runtime tersedia di `runtimeQueue.counts`. Proses mati dapat kehilangan antrean.

## Runtime server dan worker

Flag awal di .env.example menonaktifkan pilot. Untuk pengujian nonproduksi saja, set KATAKU_SYNTHETIC_ORG_ID ke ID satu organisasi uji terisolasi, KATAKU_TRACE_ENABLED=true dan KATAKU_TRACE_SAMPLE_RATE=1. Pastikan AGENT_SDK_TRACING_ENABLED=false dan KATAKU_PROTECT_MODE=off. Isi kelima variabel FI yang sama pada server dan worker. Drain lalu mulai ulang keduanya. Tanpa tenant atau konfigurasi ekspor lengkap, observer runtime tidak aktif. CLI menggunakan identitas sintetis sendiri dan perlu --collector untuk mengirim data.

Sampling memakai bucket HMAC dari tenant dan run. Pertahankan key dan rate yang sama selama resume. Rotasi key mengubah ID korelasi. Versi prompt dipertahankan melalui checkpoint. Evaluasi simulator berjalan lewat CLI, sedangkan evaluasi dashboard berjalan otomatis saat flag Eval aktif. Tidak ada LLM judge atau optimasi prompt otomatis.

Untuk rollback, nonaktifkan Trace dan Evaluasi otomatis, pilih Protect Nonaktif, simpan, lanjutkan Plan tertunda dan periksa tidak ada ekspor baru. Runtime dan format checkpoint lama tetap berlaku. Untuk data uji gunakan retensi tujuh hari sesuai usulan pilot, verifikasi penghapusan dan isolasi dengan operator tenant terpisah sebelum memperluas akses.
