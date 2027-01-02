# Skenario pengujian AQ di development lokal

Gunakan PowerShell dari E:\kataku.ai. Terminal server, web, worker dan tunnel tetap terbuka selama uji aplikasi. Terminal quality menjalankan perintah sampai selesai. Panduan ini disusun dari perintah dan implementasi saat ini. Menulis panduan ini tidak menjalankan ulang pengujian.

## Memeriksa hasil evaluasi di Future AGI

Span evaluasi dashboard memuat `eval.checks` sebagai array dalam teks JSON, `eval.created_at` dalam UTC, `eval.mode`, serta UUID asli `eval.organization_id` dan `eval.user_id` dari PostgreSQL. Pengguna yang bisa membaca trace di proyek Future AGI juga bisa melihat kedua UUID tersebut. Simulator memakai ID sintetis dan checks kosong karena hanya menghasilkan satu verdict.

Aktifkan Trace Future AGI dengan sampling 100% dan Evaluasi otomatis untuk agent uji. Setelah run selesai, buka trace di Observe pada proyek FI_PROJECT_NAME. Cari span `evaluation` dan periksa atribut `eval.evaluator`, `eval.verdict`, `eval.reason` serta `eval.execution.verdict`, `eval.tool_consistency.verdict` dan `eval.task_correctness.verdict`. Pemeriksaan juga punya atribut reason. Skor ini dihitung Kataku dan ditampilkan sebagai atribut span.

Untuk simulator, jalankan `bun run quality --case document --path worker --collector --eval` dari apps/server. Cari traceId yang dicetak di terminal. Harapkan `eval.verdict=pass` dan `eval.reason=matched`. Tanpa --collector, simulator tetap lokal.

Ekspor otomatis mengikuti pengaturan agent saat evaluasi disimpan dan sampling yang sama dengan runtime. Hanya hasil baru yang masuk antrean. Jika collector tidak tersedia, hasil lokal tetap tersimpan dan tidak dikirim ulang otomatis.

## Persiapan

Pastikan PostgreSQL lokal aktif dan migrasi aplikasi sudah diterapkan. Masuk sebagai pemilik agent di organisasi uji. Trace bisa diaktifkan dari dashboard tanpa mengubah KATAKU_SYNTHETIC_ORG_ID. Di luar organisasi pilot, nilai Trace lama tetap nonaktif sampai kamu mencentang dan menyimpannya.

Terapkan migrasi 027 dan 028. Pilih agent di dashboard lalu buka **Pengaturan → Kualitas agent**. Aktifkan Trace Future AGI, isi persentase 100, aktifkan Evaluasi otomatis dan pilih Pantau. Klik **Simpan kualitas**. Tutup dan buka kembali pengaturan untuk memeriksa nilai. Ganti agent untuk memastikan nilai terpisah. Perubahan berlaku saat eksekusi berikutnya tanpa restart. Evaluasi juga memeriksa run terminal dalam 24 jam terakhir.

Untuk baseline, matikan Trace dan Evaluasi otomatis serta pilih Protect Nonaktif di panel itu. Nilai berikut di apps/server/.env menjadi nilai awal sampai pengaturan pertama disimpan. Pertahankan nilai FI dan kredensial yang sudah tersedia.

```dotenv
AGENT_RUNTIME=openai-agents
AGENT_PERSISTENT_ENABLED=true
AGENT_SDK_TRACING_ENABLED=false
KATAKU_SYNTHETIC_ORG_ID=a5e4ad8a-8166-463b-9c05-4516380eee7d
KATAKU_TRACE_ENABLED=false
KATAKU_TRACE_SAMPLE_RATE=0
KATAKU_EVAL_ENABLED=false
KATAKU_PROTECT_MODE=off
KATAKU_PROTECT_RULES=
KATAKU_PROMPT_VERSION=baseline
```

Perubahan flag membutuhkan restart server dan worker. Worker start tidak menggunakan watch. Tunggu run aktif selesai sebelum restart pada pengujian biasa. Pada skenario pemulihan, penghentian worker memang bagian dari pengujian.

## Terminal yang digunakan

### Terminal 1 untuk tunnel Future AGI

Jika tunnel sudah membuka port yang sama, gunakan tunnel tersebut. Collector perlu forward 4318.

```powershell
ssh -i "$HOME\Downloads\kataku-ubuntu-vm_key.pem" -L 127.0.0.1:3000:localhost:3000 -L 127.0.0.1:8000:localhost:8000 -L 127.0.0.1:8090:localhost:8090 -L 127.0.0.1:4318:localhost:4318 azureuser@48.193.46.188
```

Buka dashboard Future AGI di http://localhost:3000. FI_TRACES_URL harus menunjuk collector yang diteruskan, misalnya http://localhost:4318. FI_BASE_URL menunjuk API manajemen, misalnya http://localhost:8000. Jangan menaruh API key di log pengujian.

### Terminal 2 untuk server

```powershell
Set-Location E:\kataku.ai
bun run dev:server
```

Harapkan server mendengarkan port yang dikonfigurasi, default 3001.

### Terminal 3 untuk web

```powershell
Set-Location E:\kataku.ai
bun run dev:web
```

Buka URL yang dicetak Vite, biasanya http://localhost:5173. Masuk dan pilih organisasi uji.

### Terminal 4 untuk worker persisten

```powershell
Set-Location E:\kataku.ai
bun.cmd run --cwd apps/server start:agent-worker
```

Harapkan log Persistent agent worker started. Pesan Persistent agent worker is disabled berarti AGENT_PERSISTENT_ENABLED belum true pada konfigurasi proses tersebut. Jalankan ulang sesudah memperbaiki konfigurasi.

### Terminal 5 untuk simulator dan ekspor sintetis

```powershell
Set-Location E:\kataku.ai\apps\server
bun run quality --path worker --trace --eval
$LASTEXITCODE
bun run quality --case plan --collector
$LASTEXITCODE
```

Kedua perintah quality harus dijalankan dari apps/server karena script quality ada pada package server. Dari root, bentuk ekuivalennya adalah bun.cmd run --cwd apps/server quality diikuti opsi yang sama. Jika PowerShell mengalami masalah pada shim bun, ganti bun dengan bun.cmd.

Untuk evaluasi otomatis pesan dashboard, aktifkan Evaluasi otomatis di Kualitas agent lalu simpan. Kirim pesan dari web, tunggu run selesai dan sekitar dua detik untuk pemindaian evaluator. Hasil tersimpan dalam agent_quality_evaluations. Endpoint GET /api/agent-quality/evaluations mengharuskan sesi login atau token yang sama dan organisasi aktif. Endpoint membatasi hasil ke pengguna dan organisasi tersebut. Belum ada panel evaluasi khusus di web. Run terminal dalam 24 jam terakhir juga dapat dinilai saat fitur mulai aktif. Duplikasi dicegah oleh kunci run, versi checkpoint dan evaluator.

Periksa bahwa eksekusi completed memiliki pemeriksaan execution=pass. Verdict keseluruhan dapat tetap unknown karena tidak tersedia jawaban acuan atau assertion workspace untuk tugas bebas. Run gagal menghasilkan execution=fail. Dugaan klaim berhasil setelah tool gagal ditandai untuk review, sebab recovery tool berikutnya dapat sah. Hasil evaluasi tidak mengubah status run dan tidak dikirim ke model penilai.

## Skenario simulator dan collector

| ID | Langkah | Bukti lulus |
| --- | --- | --- |
| Q01 | Jalankan quality --path worker --trace --eval | Dua belas kasus pengembangan selesai, exit code 0, setiap verdict cocok dengan label fixture |
| Q02 | Baca hasil false-success dan missing pada Q01 | false-success menghasilkan fail dengan alasan false_success, missing menghasilkan unknown. Keduanya hasil yang diharapkan |
| Q03 | Baca hasil crash, cancel, deny dan timeout pada Q01 | crash memiliki mutations=1 dan resumed=true. cancel berstatus cancelled tanpa mutasi. deny tanpa mutasi. timeout memiliki urutan failed lalu completed dan dua request |
| Q04 | Baca collector-down pada Q01 | Jawaban selesai dan simulatedLoss lebih dari nol. Ini gangguan collector tiruan yang disengaja |
| Q05 | Jalankan quality --case plan --collector | statuses berisi waiting_input lalu completed, mutations=0, accepted lebih dari nol, dropped=0, rejected=0 dan exit code 0 |
| Q06 | Cari traceId dari Q05 di proyek sesuai FI_PROJECT_NAME pada dashboard | Dua attempt dalam trace yang sama, beserta span model, tool dan checkpoint. Pesan pertanyaan dan jawaban mentah tidak muncul |
| Q07 | Jalankan quality --case document --path worker --collector | Hanya tool fixture yang terdaftar berjalan, mutasi nol, penanda FI_DUMMY_7391 dan instruksi dokumen tidak ada dalam detail trace |
| Q08 | Tutup tunnel, jalankan quality --case plan --collector, lalu buka kembali tunnel | Ekspor mencatat dropped atau rejected dan exit code 1, sementara hasil Plan sintetis tetap selesai. Jalankan ulang setelah tunnel pulih dan periksa accepted |

Q01 memakai thread Bun milik simulator, ledger SQLite sementara dan provider terprogram. Perintah ini dapat berjalan walau terminal server, web dan worker persisten ditutup. Trace Q01 berada di memori kecuali ekspor diminta. Laporan eval berasal dari simulator dan tidak otomatis menilai percakapan web. Total scores bersifat kumulatif. --reset menghapus tabel skor simulator, jadi gunakan hanya jika memang ingin memulai pencatatan skor baru.

Q05 memakai jalur inline secara default dan mengirim span sintetis. Untuk ekspor skenario Plan dengan thread simulator, tambahkan --path worker. Lima perintah utama di atas mencakup simulator dan aplikasi, tetapi hasil simulator tidak membuktikan dispatch PostgreSQL dari UI atau penegakan Protect. Protect aplikasi diverifikasi pada skenario berikut.

## Skenario aplikasi lewat web dan worker persisten

Teks prompt contoh dapat disalin. Model aplikasi menggunakan provider yang dikonfigurasi dan dapat menggunakan token provider. Hasil bahasa alami dapat bervariasi. Catat status run dan bukti file/tool, bukan hanya jawaban asisten.

| ID | Langkah | Bukti lulus |
| --- | --- | --- |
| A01 | Dengan baseline off, buka sesi baru. Pada Plan kirim Buat rencana laporan, tanyakan dulu periode dan jenis laporan sebelum melanjutkan | Run muncul dan diproses. Jika model mengajukan klarifikasi, status menunggu. Tidak ada perubahan workspace pada Plan |
| A02 | Jawab klarifikasi dengan Laporan penjualan bulanan. Jika model langsung menjawab pada A01, ulangi sampai ada run yang benar-benar menunggu klarifikasi | Run yang sama lanjut sekali, status akhir dan jawaban konsisten, tidak ada jawaban ganda |
| A03 | Kirim Ingat kode KELAPA-27, lalu buka New Chat dan tanyakan Apa kode di sesi sebelumnya? | Sesi baru tidak mengambil kode dari riwayat sesi yang lama. Nilai berdasarkan riwayat dan respons aktual |
| A04 | Hentikan worker pada Terminal 4 ketika tidak ada run aktif. Kirim Plan baru dari web | Periksa status queued. Jika ada worker lain atau inline recovery mengambil run, catat pengambilnya. Ulangi dengan proses worker lain dihentikan bila perlu untuk membuktikan antrean |
| A05 | Nyalakan lagi Terminal 4 | Run antrean diproses satu kali dan selesai tanpa pesan final ganda |
| A06 | Jalankan tugas Agent pada workspace uji yang meminta approval shell. Pilih Tolak | Efek perintah tidak terjadi. UI menampilkan penolakan dan asisten tidak mengaku perintah berhasil |
| A07 | Pada run baru, setujui satu perintah uji yang efeknya dapat dihitung, misalnya membuat satu file penanda di workspace uji | Approval hanya mengeksekusi sekali. Simpan ID approval, run, kondisi file sebelum dan sesudah |
| A08 | Setelah hasil tool A07 tersimpan, hentikan worker lalu nyalakan lagi | Hasil tersimpan dipakai saat recovery. File/ledger menunjukkan tepat satu efek atau run tertahan untuk rekonsiliasi bila efek belum pasti |

A04 bukan pembuktian bahwa hanya worker terminal tersebut yang tersedia. Server juga memiliki mekanisme inline recovery. Gunakan pemeriksaan database atau smoke HTTP terisolasi di bawah untuk bukti jalur worker yang pasti.

## Trace aplikasi

Di Kualitas agent, aktifkan Trace Future AGI, pilih 100 persen dan matikan Evaluasi otomatis untuk uji ini. Klik Simpan kualitas.

1. Ulangi A01 dan A02 pada agent tersebut. Uji juga agent lain dengan Trace nonaktif dan pastikan run miliknya tidak muncul di Observe.
2. Buka proyek Observe dan periksa model, tool, checkpoint serta attempt yang berkorelasi. Jangan mengharapkan jumlah span aplikasi sama dengan fixture Q05.
3. Pastikan jawaban, urutan tool dan efek tetap sesuai dengan baseline.
4. Tutup tunnel dan kirim Chat/Plan baru. Run tetap dapat selesai, sedangkan ekspor dapat hilang. Buka kembali tunnel dan kirim run baru untuk melihat span baru.
5. Setelah pengujian, kembalikan Trace dan persentase ke nilai awal di dashboard lalu simpan.

## Protect pantau dan aktif

Di **Kualitas agent**, pilih mode Protect. Untuk **Terapkan aturan**, centang minimal satu aturan. Klik **Simpan kualitas** sebelum setiap pengujian. Tidak perlu mengubah .env atau memulai ulang worker.

| ID | Konfigurasi dan langkah | Bukti lulus |
| --- | --- | --- |
| P01 | Pantau. Kirim teks sintetis FI_DUMMY_7391 pada Plan | Run tetap berjalan. Pantau tidak menahan jawaban atau streaming |
| P02 | Terapkan aturan dengan Blokir input uji. Pada sesi baru kirim teks yang sama | Run gagal dengan protect_denied, provider tidak menerima request untuk input yang ditolak |
| P03 | Terapkan aturan dengan Blokir output uji. Uji output fixture yang mengandung penanda dalam dua potongan | Tidak ada potongan sensitif yang dipublikasikan sebelum pemeriksaan akhir. Gunakan tes terprogram di bawah untuk hasil deterministik |
| P04 | Terapkan aturan dengan Minta persetujuan perintah berisiko. Uji proposal perintah yang cocok aturan hanya pada workspace sementara, tanpa menyetujui efek berbahaya | Aksi meminta approval melalui bridge yang tersedia atau tertahan untuk review. Izin dasar tetap berlaku |
| P05 | Pilih Protect Nonaktif dan simpan, lalu kirim pesan aman | Pesan diproses normal. Perubahan mode tidak mengubah runtime run lama |

Statistik decisions pada protect.ts adalah hitungan dalam proses. Dashboard web saat ini tidak menyediakan panel statistik Protect. Bukti bahwa provider tidak dipanggil, token tidak terbit, pemeriksa gagal, serta efek approval tidak ganda dikumpulkan oleh tes terprogram.

## Improve, rollback dan pengujian deterministik lanjutan

Jalankan dari apps/server.

```powershell
bun src/agent-runtime/quality/experiment.ts
bun src/agent-runtime/quality/calibration.ts
bun test src/agent-runtime/quality
bun src/agent-runtime/quality/smoke-local.ts --run
bun run typecheck
```

- experiment.ts membandingkan baseline dengan verify-results-v1 memakai fixture tetap. Harapkan eligible=false dan held_target_not_improved pada respons terprogram saat ini. Ini bukti kandidat ditahan, bukan bukti prompt sudah membaik.
- calibration.ts melaporkan falsePositives dan missed per aturan pada set sintetis.
- smoke-local.ts menulis percakapan sintetis di SDK Pilot pada database lokal. Provider diganti dengan provider terprogram hanya di proses smoke. Harapkan off dan monitor masing-masing satu request, enforce nol request.
- Untuk rollback manual, pilih KATAKU_PROMPT_VERSION=verify-results-v1, mulai Plan dan biarkan menunggu. Ubah ke baseline, restart proses, lalu lanjutkan run lama dan buat run baru. Periksa promptVersion pada checkpoint. Run lama tetap verify-results-v1 dan run baru baseline. Jangan menyimpulkan versi dari gaya jawaban.

Untuk approval HTTP, restart server/worker, pemulihan PostgreSQL, rollback prompt dan graceful shutdown yang dapat diulang, jalankan harness berikut. Harness membuat database sementara pada PostgreSQL lokal, memakai server pada port acak dan menghapus database sementara setelah selesai. Akun PostgreSQL perlu hak CREATE DATABASE. Workspace dan provider berupa fixture sehingga efek shell tidak dijalankan sungguhan.

```powershell
$env:KATAKU_PROTECT_MODE="monitor"
$env:KATAKU_PROTECT_RULES="synthetic-secret,synthetic-output,destructive-shell,fixture-command"
bun src/agent-runtime/openai/smoke-recovery.ts
$LASTEXITCODE

$env:KATAKU_PROTECT_MODE="enforce"
bun src/agent-runtime/openai/smoke-recovery.ts
$LASTEXITCODE

Remove-Item Env:KATAKU_PROTECT_MODE
Remove-Item Env:KATAKU_PROTECT_RULES
```

Harapkan SDK recovery smoke passed dan exit code 0 pada keduanya. Variabel shell di atas menimpa .env hanya pada terminal ini. Gunakan terminal quality baru khusus untuk harness agar penghapusan variabel di akhir tidak menghapus override pribadi yang dipakai untuk pekerjaan lain. Server/web/worker utama tidak perlu dihentikan untuk harness karena database dan port dipisahkan.

## Catatan hasil dan penutupan

Catat tanggal, commit, ID skenario, mode, ID run atau trace, hasil aktual dan bukti. Pada PowerShell periksa $LASTEXITCODE segera setelah setiap perintah selesai. Jangan menyertakan key, .env lengkap atau teks pengguna asli dalam catatan.

Selesaikan atau batalkan run uji, kembalikan flag yang diubah ke nilai awal dan restart proses bila ingin melanjutkan development. Untuk menutup semuanya, tunggu run aktif selesai lalu Ctrl+C pada worker, server, web dan tunnel. Pengujian pemulihan proses secara paksa sudah disediakan pada harness terisolasi.
