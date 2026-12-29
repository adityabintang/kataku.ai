# Delivery Gate antislop: redesain chat dan respons AI (29 Desember 2026)

Mode: during. Arah desain: `DESIGN.md`.
Design Read: panel chat untuk orang yang menyuruh agent bekerja, bahasa visual `DESIGN.md` (netral, satu aksen oranye), ENERGY 1 / RHYTHM 2 / MOTION 1.

Cara uji: aplikasi nyata dengan database sementara dan provider LLM tiruan yang kompatibel OpenAI, lewat Chromium di 1280px dan 320px, pada jalur chat biasa dan jalur agent persisten.

Hasil: semua butir PASS, kecuali dua yang dicatat apa adanya (R-33 dan Design Read).

## Block 1: Hard Gate

- R-02 PASS: 0 em dash pada baris yang ditambahkan.
- R-03 PASS: lebar halaman 320px di viewport 320px, tanpa elemen yang keluar kotak. Target sentuh di chat minimal 44px (di galeri tersisa satu kolom alamat baca-saja 32px).
- R-17 PASS: angka berasal dari data yang tercatat (token provider, durasi); perkiraan diberi kata "sekitar".
- R-18 PASS: tidak ada testimoni.
- R-23 PASS: tidak ada logo, foto, atau aset baru.
- R-24 PASS: tidak ada link navigasi baru; galeri hanya ada di mode development dan tidak masuk build produksi.
- R-25 PASS: pemindaian teks yang dirender (galeri, chat, chat kosong, pemilih model, popover, konfirmasi checkpoint) menemukan 0 teks di bawah AA setelah inisial avatar digelapkan.
- R-26 PASS: kontrol mati yang ditemukan sudah diperbaiki (pemilih reasoning disembunyikan bila tidak ada pilihan; tiga tombol contoh di galeri kini bereaksi).
- R-27 PASS: chat kosong; "Menunggu model", "Memuat daftar model", "Memuat isi"; kartu galat run, galat pratinjau artifact, galat daftar model. Kartu galat run diuji di browser, yang lain diperiksa lewat kode.
- R-28 PASS: tidak ada FAQ.
- R-32 PASS: penelusuran Tab menunjukkan fokus terlihat pada kontrol chat (tombol "Tolak" tadinya tanpa cincin, sudah diperbaiki). Escape menutup pemilih model, edit pesan, dan konfirmasi checkpoint. Di luar chat, tab navigasi bawah di ponsel tidak punya cincin fokus (sudah begitu sebelumnya, tidak diubah).
- R-33 CATATAN: sebagian edit source diterapkan lewat perintah penggantian teks di shell. Hasilnya kode biasa di source tanpa skrip patch di repo, tetapi cara itu melanggar bunyi aturan.
- R-34 PASS: hanya ada tema terang.
- R-35 PASS: lihat daftar klik di bawah.
- R-36 PASS: tidak ada klaim keamanan atau performa.
- R-37 PASS: arah dari `DESIGN.md`, yang diperbarui dengan pola baru.
- R-38 PASS: isi galeri berlabel "data contoh"; chat hanya menampilkan data tercatat.

## Block 2: Purpose-Gate

- R-01 PASS: satu gradien, shimmer teks sebagai tanda "sedang berjalan".
- R-04 PASS: ikon Lucide sudah dipakai proyek ini; tiap ikon menandai jenis langkah, status, atau aksi.
- R-06 PASS: mono hanya untuk terminal, kode, patch, dan path.
- R-07 PASS: tanpa pola latar.
- R-08 PASS: tanpa panah dekoratif pada tombol.
- R-09 PASS: pill hanya untuk status atau label nyata (model, "data contoh", "Ke pesan terbaru").
- R-10 PASS: tanpa glassmorphism.
- R-12 PASS: shadow hanya pada composer (`--shadow-raise`), popover, dan cincin fokus.
- R-13 PASS: tanpa glow.
- R-14 PASS: kartu dipakai untuk hasil dan keputusan; aktivitas lain berupa baris ringkas.
- R-19 PASS: spinner, shimmer, dan masuknya pesan 160ms; mati pada reduced motion.
- R-22 PASS: tanpa ilustrasi.

## Block 3: Liveliness

- Dial ditetapkan PASS: ENERGY 1 / RHYTHM 2 / MOTION 1.
- Konsisten dengan dial PASS: transkrip tenang, ritme berasal dari selang-seling bubble, baris trace, dan kartu.
- Fokus per layar PASS: composer; saat menunggu keputusan, kartu konfirmasi berbingkai warning.
- Whitespace struktural PASS: giliran percakapan dipisahkan jarak dan marker.
- Satu aksen PASS: oranye untuk status aktif, fokus, dan link.
- Motif identitas PASS: sapaan chat kosong dengan nama agent dalam serif italic.
- Design Read sebelum pengerjaan TIDAK TERBUKTI: arah diambil dari `DESIGN.md`, tetapi baris Design Read baru saya catat di laporan ini.

## Block 4: Craftsmanship

- C-1 PASS: alasan pola tercatat di `DESIGN.md` dan Block 2.
- C-2 PASS: sama dengan R-26.
- C-3 PASS: tiap komponen hanya muncul bila datanya ada.
- C-4 PASS: diuji di dua lebar, dengan keyboard, dan setelah muat ulang.
- C-5 PASS: tidak ada data karangan.
- R-05 PASS: bukan layout halaman template.
- R-11 PASS: radius mengikuti token; pill hanya untuk kontrol kecil.
- R-15 PASS: label tombol menyebut aksinya ("Setujui dan jalankan", "Pulihkan ke sini").
- R-16 PASS: tanpa buzzword.
- R-20 PASS: memakai token dan motif kataku.
- R-21 PASS: tema terang mengikuti `DESIGN.md`.
- R-29 PASS: netral, satu aksen, warna status semantik.
- R-30 PASS: bentuk komponen mengikuti referensi yang diminta pengguna, dengan token kataku.
- R-31 PASS: alasan per keputusan ada di `DESIGN.md` dan laporan ini.

## Daftar klik (R-35)

Galeri (diklik dan hasilnya dicek): buka tutup baris trace; tab sandbox dengan klik dan panah; salin terminal, stack trace, hash commit; setujui konfirmasi; preview web mode ponsel dan tab baru; hapus lampiran; hentikan terminal; pilih model; Shift+Enter, Enter, tombol berhenti; checkpoint batal dan pulihkan; versi pesan; message scroller; pilih file di file tree; nama dan pratinjau artifact.

Aplikasi nyata: kirim dan hentikan; setujui dan tolak perintah shell; slash command; menu lampiran, panel Skills dan GitHub, `@`, unggah dan tempel file; cari dan ganti model; reasoning; popover context; canvas (zoom, geser, pas ke layar); pratinjau, salin, unduh, dan buka artifact; ke pesan terbaru; salin pesan dan jawaban; coba lagi; ubah pesan; pindah versi; pulihkan checkpoint dan lihat lanjutannya; file tree di chat dan panel proyek.

Belum diklik pada data nyata: "Hentikan" pada perintah sandbox yang berjalan, muat ulang web preview (keduanya butuh Daytona), dan "Lanjutkan" pada run yang dijeda. Handler dan endpointnya diperiksa lewat kode.
