# Delivery Gate: preview proyek dan kartu pertanyaan

Mode antislop: selama pengerjaan. Arah desain: screenshot pengguna dengan token warna Kataku.
Design Read: workspace produktivitas untuk pengguna Kataku, ENERGY 1 / RHYTHM 2 / MOTION 1.
Cakupan: file tree proyek, kartu pertanyaan, pemicu sidebar kiri, dan handle resize panel.

## Hard Gate
- R-02 PASS: baris baru di apps/web/src tidak memuat em dash.
- R-03 PASS: overflow horizontal 0 pada 360, 900, 1024, dan 1280 px; pencarian tree dan kartu pertanyaan beradaptasi pada lebar kecil.
- R-17 PASS: tidak ada statistik baru.
- R-18 PASS: tidak ada testimoni.
- R-23 PASS: tidak ada logo, avatar, atau aset baru.
- R-24 PASS: tidak ada tautan navigasi baru.
- R-25 PASS: teks memakai token tinta Kataku di atas putih atau abu muda; ikon nonaktif dikecualikan.
- R-26 PASS: pencarian file memfilter tree; toggle latar belakang meringkas pertanyaan yang tetap menunggu jawaban dan bisa dibuka kembali.
- R-27 PASS: panel punya keadaan kosong, memuat, dan galat; galat terlihat saat Muat ulang dengan kunci palsu.
- R-28 PASS: tidak ada FAQ.
- R-32 PASS: pencarian punya label, tree mempertahankan navigasi panah/Enter, toggle memakai checkbox asli; fokus input dan tombol terlihat.
- R-33 PASS: perubahan ditulis langsung di source.
- R-34 PASS: tidak ada pengalih tema.
- R-35 PASS dengan batasan: Chromium menguji pencarian tree, pilihan/custom/skip, toggle latar belakang saat pindah chat, drag/Home/End pada 1024 dan 1280 px, serta 360 px. Layar penuh tidak bisa dibuka di headless; hanya diperiksa lewat kode.
- R-36 PASS: tidak ada klaim baru.
- R-37 PASS: arah dari screenshot pengguna.
- R-38 PASS: proyek contoh hanya ada di database uji sementara.

## Purpose-Gate
- R-01 PASS: tidak ada gradien atau glow.
- R-04 PASS: ikon dan caret hanya menandai aksi tree; warna terpilih dan toggle memakai aksen Kataku, bukan warna screenshot sumber.
- R-06 PASS: monospace hanya untuk kode dan nama file.
- R-07, R-08 PASS: tidak ada pola latar atau panah dekoratif.
- R-09 PASS: tidak ada badge baru.
- R-10, R-12, R-13 PASS: tidak ada blur, bayangan, atau glow baru.
- R-14, R-19, R-22 PASS: tidak ada kartu fitur, animasi, atau ilustrasi baru.

## Liveliness
- PASS: dial dinyatakan; satu fokus per permukaan; jarak memisahkan bar, pohon file, dan kode; aksen oranye hanya untuk tab aktif, pilihan, dan file terpilih; motif Kataku tetap.

## Craftsmanship dan Quality Locks
- C-1 sampai C-5 PASS: tiap kontrol berfungsi; tidak ada konten rekaan.
- R-05, R-11, R-15, R-16, R-20, R-21, R-29, R-30, R-31 PASS: susunan mengikuti referensi dan token Kataku; pemicu berada di sidebar/rail, handle jelas untuk menemukan dan memperlebar panel tanpa batas lebar tetap.
