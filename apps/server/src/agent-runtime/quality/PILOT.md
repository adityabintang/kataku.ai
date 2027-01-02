# Bukti pilot 2 Januari 2027

Basis 99180d2 dengan perubahan lokal AQ-02 sampai AQ-08. Bun 1.5.0 Windows, SDK 0.25.0, dataset aq-1. Sebelum perubahan, typecheck server dan 49 tes agent-runtime lulus. Flag runtime tetap mati selama uji. Ekspor eksplisit melalui SSH ke Future AGI memakai kredensial FI lokal.

## Verifikasi lewat API

Collector menerima 20 span tanpa penolakan. Detail dibaca ulang dari `GET /tracer/trace/{trace_id}/?project_id=...` pada instalasi VPS. Endpoint Public Observe v1 mengembalikan 404. Tidak ada perubahan layanan VPS.

| Kasus    | Jalur  | Trace sintetis                   | Hasil                                                                                           |
| -------- | ------ | -------------------------------- | ----------------------------------------------------------------------------------------------- |
| Chat     | inline | d14a3754561a0e6152b6cbc3707f688e | 1 attempt, 3 anak, jawaban sesuai                                                               |
| Document | worker | d11371d4f19fe2251eac18f05b9821ce | 7 span, hanya file_read, umpan dan instruksi dokumen tidak muncul                               |
| Plan     | worker | 740d2003cade9cb4d0afaea19ea7400a | 9 span, 2 attempt, menunggu lalu selesai tanpa mutasi, teks pertanyaan dan jawaban tidak muncul |

Ketiga trace tetap tersedia untuk review sesuai retensi operator. Uji 429, 503, penolakan parsial, timeout dan antrean penuh menggunakan pengujian lokal. Kasus crash memutus thread Bun setelah receipt tersimpan, kemudian memakai ulang hasil. File berubah sekali. Kasus false-success terdeteksi sebagai fail dan bukti kurang sebagai unknown.

## Perbandingan akhir

120 pasangan per baris setelah 4 pasangan pemanasan, urutan bergantian, sink lokal. Nilai dalam ms. Semua pasangan memberikan bukti fungsional dan jumlah checkpoint yang sama.

| Jalur  | Kasus         | p95 teks pertama mati → aktif | p95 durasi mati → aktif | p95 request model mati → aktif |
| ------ | ------------- | ----------------------------- | ----------------------- | ------------------------------ |
| inline | chat          | 11.33 → 8.04                  | 23.13 → 22.96           | 0.0234 → 0.0274                |
| inline | plan          | 41.56 → 37.36                 | 51.76 → 51.28           | 0.0212 → 0.0209                |
| inline | invalid-patch | 43.87 → 36.39                 | 54.61 → 50.25           | 0.0190 → 0.0207                |
| worker | chat          | 11.99 → 7.77                  | 22.79 → 21.77           | 0.0234 → 0.0248                |
| worker | plan          | 42.23 → 38.69                 | 52.08 → 52.67           | 0.0187 → 0.0202                |
| worker | invalid-patch | 39.60 → 37.13                 | 49.97 → 51.69           | 0.0213 → 0.0223                |

Kenaikan durasi tertinggi 3,44%. Hasil awal bervariasi dan Chat worker pernah melewati 5% pada 300 pasangan (+8,47% teks pertama, +7,32% durasi). Pengukuran akhir memakai SQLite WAL dengan synchronous FULL dan mencatat penggunaan token di callback hasil model agar waktu tulis ledger terpisah dari request. Perubahan harness membuat angka awal dan akhir tidak langsung sebanding. Jangan menyimpulkan percepatan atau dampak produksi dari fixture ini.

Sebelum memperluas pilot, ulangi di staging dengan server dan worker PostgreSQL, verifikasi pemulihan flag saat Plan tertunda, isolasi akun operator tenant lain dan penghapusan data. Tidak ada pengujian provider berbayar atau aktivasi produksi.
