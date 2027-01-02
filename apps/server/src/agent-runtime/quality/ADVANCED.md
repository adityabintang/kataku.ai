# Status AQ-09 sampai AQ-11

Versi prompt tersedia di prompts.ts. KATAKU_PROMPT_VERSION memilih baseline atau verify-results-v1 untuk run baru. Checkpoint menyimpan promptVersion. Resume historis tanpa versi memakai baseline. Rollback memilih baseline untuk run baru. Jangan hapus versi yang masih dipakai run tertunda.

Pembandingan laporan operator dapat dijalankan dari apps/server.

```sh
bun src/agent-runtime/quality/compare.ts active.json candidate.json 1
```

Setiap berkas berisi array Measurement sesuai improve.ts. Model, fixture dan anggaran tiap kasus harus sama. Hasil meliputi perubahan kasus, token, p95 dan biaya. Data biaya yang tidak tersedia menahan kandidat. Laporan ini memerlukan bukti hasil eksekusi terpisah, bukan label yang dibuat oleh pembanding.

KATAKU_PROTECT_MODE menerima off, monitor dan enforce. Produksi selalu off. KATAKU_PROTECT_RULES berisi daftar ID aturan aktif dipisahkan koma. Aturan bawaan synthetic-secret dan synthetic-output hanya mendeteksi penanda sintetis. destructive-shell merupakan aturan awal untuk pengujian. Aturan ini belum disetujui untuk produksi.

Monitor mencatat hitungan dan durasi tanpa isi teks melalui decisions di protect.ts. Enforce menahan output dalam batas 64 KiB dan memeriksa hasil provider sebelum checkpoint. Kegagalan pemeriksa wajib menahan eksekusi melalui RunRecoveryPause.

Eksperimen sintetis tersedia melalui bun src/agent-runtime/quality/experiment.ts. Hasil terakhir di experiment-result.json menahan kandidat karena held_target_not_improved. Respons terprogram tidak mengukur kepekaan model terhadap prompt. Tidak ada bukti peningkatan kualitas model nyata.

Jalur legacy dan child memeriksa request dan efek tool. Penyimpanan jawaban melewati pemeriksaan output. SIGTERM/SIGINT menghentikan tambahan ekspor/eval, menolak request server baru, dan memanggil stop pada worker sebelum proses keluar.

Deny menghasilkan status failed dan kode protect_denied. Hold mempertahankan paused untuk review. Approval pada bridge runtime menambah permintaan persetujuan Kataku sebelum efek dijalankan. Jalur tanpa bridge menahan aksi untuk review. Aturan approval tidak menghapus persetujuan dasar yang sudah diperlukan.

Jalankan bun src/agent-runtime/quality/calibration.ts untuk melihat false positive dan missed per aturan pada set sintetis yang tersedia. Ini bukan pengujian menyeluruh terhadap semua bentuk shell berbahaya. Penegakan produksi tetap nonaktif.

Verifikasi staging dan PR masih perlu dilakukan. Seluruh kartu tetap In Progress sampai bukti tersebut tersedia.
