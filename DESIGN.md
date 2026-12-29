# Design System kataku.ai (Pencil / pen.dev)

Sumber kebenaran untuk UI web di `apps/web`. Token dan pola di bawah diekstrak dari file Pencil `kataku design v1` (landing), `kataku docs design` (docs), dan `Kataku Chat` (dashboard dan chat) di pen.dev. Jangan pakai warna, ukuran, atau pola di luar dokumen ini tanpa memperbarui dokumen ini dulu.

## 1. Prinsip

- Clean dan netral: latar abu terang, permukaan putih, teks hampir hitam, satu aksen oranye untuk status dan penanda aktif.
- Warna krem lama (`#f7f4ed`, `#fcfbf8`, `#eceae4`) sudah dihapus. Jangan kembalikan.
- Kedalaman dari border dan kontras permukaan, bukan shadow besar. Shadow hanya untuk focus ring, inset tipis pada tombol, dan `--shadow-raise` pada permukaan interaksi utama (composer chat dan jendela produk di hero landing).
- Motif identitas: aksen serif italic (`--font-display`) untuk satu frasa kunci di heading landing, auth, docs, dan sapaan chat kosong. Nama produk "kataku" berarti "kata-kataku", jadi suara editorial ini dipakai hemat, maksimal satu frasa per heading, tidak pernah untuk isi atau label.
- Bahasa UI: Bahasa Indonesia, spesifik, tanpa klaim yang tidak bisa dibuktikan. Tanpa em dash (U+2014) di copy UI.
- Setiap kontrol harus benar-benar berfungsi. Jangan tampilkan kontrol mati, link ke halaman yang belum ada, atau angka yang dibuat-buat.

## 2. Warna

Token didefinisikan di `:root` dalam `apps/web/src/styles.css`. Gunakan nama token, bukan hex langsung.

| Token | Nilai | Dipakai untuk |
|---|---|---|
| `--color-background` | `#f3f3f3` | Latar halaman, sidebar, rail, area di luar kartu |
| `--color-surface` | `#ffffff` | Kartu, panel, input, bubble pengguna terbalik, chat |
| `--color-surface-muted` | `#ececec` | Pill muted, chip tool, hover netral, state aktif nav |
| `--color-ink` | `#050505` | Teks utama, heading, tombol primer, bubble pengguna |
| `--color-ink-secondary` | `#595959` | Teks sekunder, deskripsi, label kecil (lolos AA di putih dan `#f3f3f3`) |
| `--color-ink-tertiary` | `#6b6b6b` | Teks tersier, ikon nonaktif, placeholder terbaca |
| `--color-border` | `#e0e0e0` | Border kartu, divider, garis pemisah |
| `--color-border-strong` | `#c9c9c9` | Border input, tombol sekunder, kontrol interaktif |
| `--color-accent` | `#e8590c` | Dot eyebrow, penanda aktif, status pending, ikon aksen |
| `--color-accent-hover` | `#d14e08` | Hover pada permukaan aksen |
| `--color-accent-soft` | `#fbe9df` | Latar pill aksen, state nav aktif, highlight agent aktif |
| `--color-accent-text` | `#b34406` | Teks aksen yang terbaca di atas permukaan terang, termasuk link Markdown (lolos AA) |
| `--color-ink-label` | `#595959` | Label grup nav dan form |
| `--color-on-accent` | `#ffffff` | Teks di atas `--color-accent` bila diperlukan |
| `--color-success` | `#1f7a45` | Status berhasil dan dot tool selesai |
| `--color-warning` | `#b97312` | Status peringatan |
| `--color-error` | `#c43d2e` | Error, aksi destruktif, status dicabut |
| `--color-info` | `#2f5fe0` | Status informasional |
| `--color-inverse-muted` | `rgba(255,255,255,0.65)` | Teks sekunder di atas permukaan ink |
| `--color-overlay` | `rgba(5,5,5,0.48)` | Overlay dialog di atas halaman |
| `--focus-ring` | `0 0 0 3px rgba(232,89,12,0.35)` | Ring fokus keyboard yang terlihat |

Catatan kontras: warna abu Pencil `#9a9a9a` untuk teks kecil tidak lolos WCAG AA di atas putih. Di web, teks kecil memakai `--color-ink-secondary` atau `--color-ink-tertiary`. Jangan turunkan kontras teks di bawah 4.5:1 untuk teks normal.

Warna identitas agent (avatar rail dan pesan) memakai siklus lima warna dari tangkapan layar Kataku Chat: aksen oranye, ink, hijau `--agent-2: #3f5d45`, ungu `--agent-3: #5d4a7a`, biru `--agent-4: #2f5fe0`. Warna ini hanya untuk avatar kecil dengan inisial putih, bukan untuk teks atau tombol.

## 3. Tipografi

- Font utama: `Inter` (400, 500, 600), dengan fallback `"Camera Plain Variable", ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`. Inter dan Instrument Serif dimuat dari Google Fonts di `apps/web/index.html` supaya tampilan konsisten di semua sistem.
- Font display: `--font-display: "Instrument Serif"`, italic, weight 400, hanya untuk elemen `<em>` di heading (lihat motif identitas di Prinsip).
- Bobot yang dipakai: 400 (isi), 500 (label, tombol, heading), 600 (penekanan, nama, marker list). Jangan pakai 700.
- Skala yang dipakai di web saat ini:
  - Hero landing: clamp(40px, 6.4vw, 80px), weight 500, line-height 1.04, letter-spacing -0.045em. Mobile 40px.
  - Judul section landing: clamp(34px, 4.2vw, 52px), weight 500, letter-spacing -0.035em. Mobile 34px.
  - Judul docs: 52px, weight 500. Judul section docs: 32px, weight 500.
  - Sapaan chat kosong: 38px, weight 500. Mobile 26px.
  - Heading kartu: 19-20px, weight 500.
  - Isi: 14-16px, weight 400, line-height 1.5-1.6.
  - Label dan tombol: 13-14px, weight 500.
  - Teks kecil dan pill: 11-12px. Teks 11px hanya untuk meta, bukan isi penting.
- Eyebrow: 12px, weight 600, uppercase, letter-spacing 1.6px, dengan dot aksen 6px radius 3px.
- Mono: `ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace` untuk kode dan key API.

## 4. Radius, spacing, dan border

- Radius: `--radius-s: 6px` (tombol, tag kecil), `--radius-m: 10px` (avatar, kartu kecil, saran chat), `--radius-input: 8px` (input dan aksi pesan), `--radius-icon: 12px`, `--radius-l: 20px` (kartu besar, modal, composer, panel chat), `--radius-xl: 28px` (stage hero, kartu CTA, panel auth). Pill memakai 999px hanya untuk chip, select di composer, dan tag status. Bubble pengguna memakai radius `18px 18px 4px 18px`.
- Shadow: `--shadow-raise: 0 1px 2px rgba(5,5,5,0.04), 0 12px 32px -16px rgba(5,5,5,0.18)` untuk composer dan jendela produk di hero saja.
- Spacing berbasis 8px. Padding section landing dan docs mengikuti pola Pencil: horizontal 80px desktop, 40px tablet, 24px mobile. Area pesan memakai padding 24px 48px desktop dan 16px mobile.
- Border: `1px solid var(--color-border)` untuk kartu pasif, `1px solid var(--color-border-strong)` untuk input dan kontrol. Jangan pakai shadow untuk memisahkan kartu.

## 5. Komponen

### Tombol

- Primer: latar `--color-ink`, teks `--color-surface`, radius `--radius-s`, padding 10px 16px, tinggi minimum 44px, shadow inset tipis `--shadow-button-inset`. Hover memakai `#2a2a2a`. Tekan memakai scale 0.96 selama 150ms ease-out; tombol nonaktif tidak scale.
- Sekunder: latar `--color-surface`, teks `--color-ink`, border `--color-border-strong`. Mengikuti komponen Pencil Button / Secondary.
- Ghost: transparan, teks `--color-ink`, hover `--color-surface-muted`.
- CTA aksen: latar `--color-accent`, teks putih, hanya untuk CTA utama di kartu ink seperti section CTA landing. Jangan jadikan aksen sebagai warna tombol kirim chat; tombol kirim memakai ink.
- Danger: latar permukaan, teks dan border error. Aksi destruktif wajib konfirmasi atau undo.
- Target sentuh minimum 44px. Ikon tombol memakai `currentColor`.

### Input dan form

- Latar `--color-surface`, border `--color-border-strong`, radius `--radius-input`, padding 8px 12px, tinggi minimum 44px.
- Label selalu terlihat; placeholder bukan label. Placeholder memakai `--color-ink-tertiary`.
- Fokus: border menguat dan `:focus-visible` memakai `--focus-ring`. Jangan hapus indikator fokus.
- Checkbox dan radio harus reset eksplisit dari aturan global input: width, height, min-height, dan padding diatur sendiri. Checkbox 18px, radius 4px, centang putih di atas ink saat aktif.
- Error form memakai `role="alert"` atau `aria-describedby`, plus cara pemulihan yang jelas.

### Kartu, pill, dan chip

- Kartu fitur: latar `--color-surface`, border `--color-border`, radius `--radius-l`, padding 28px.
- Pill muted: latar `--color-surface-muted`, teks `--color-ink-secondary`, radius 999px, padding 4px 10px.
- Pill aksen: latar `--color-accent-soft`, teks `--color-accent-text`, ikon `--color-accent`.
- Chip tool: pill putih atau muted dengan dot status 6px. Status selesai memakai dot `--color-success` dan label teks, bukan warna saja.
- Tag: latar `--color-surface-muted`, teks `--color-ink`, 12px weight 500.

### Navigasi dan layout

- Landing: nav horizontal di atas latar `--color-background`, link 14px `--color-ink-secondary`, aksi Masuk (ghost) dan Buat akun (primer). Section gelap memakai latar `--color-ink` dengan kartu permukaan putih di dalamnya.
- Docs: sidebar permukaan putih 280px dengan pencarian berlatar `--color-background`, nav aktif memakai `--color-accent-soft` dan `--color-accent-text`, area artikel maksimal 904px dengan padding 36px 72px.
- Dashboard: grid rail 56px, sidebar 248px, chat minmax(0, 1fr), tinggi 100dvh. Rail dan sidebar berlatar `--color-background`; chat adalah panel inset berlatar `--color-surface` dengan margin 8px, border `--color-border`, radius `--radius-l`. Panel proyek coding memakai perlakuan yang sama. Di mobile panel kembali full-bleed tanpa radius.
- Tombol "Chat baru" memakai gaya primer (ink). Avatar agent aktif di rail memakai ring aksen 2px dengan jarak 2px.
- Landing memakai stylesheet terpisah `apps/web/src/landing.css` dengan prefix `.lp-`. Komposisi: hero tengah + stage produk gelap, split sticky untuk cara kerja, tab kegunaan agent, section gelap untuk pairing, daftar definisi untuk ruang kerja, kartu CTA gelap.
- Item nav aktif memakai `--color-surface-muted` dan weight 500. Agent aktif di sidebar memakai `--color-accent-soft` dengan border aksen. Avatar agent aktif di rail memakai ring aksen.
- Urutan DOM sama dengan urutan visual. Pakai properti logis seperti `margin-inline-start` bila arah penting.

### Chat

Kode ada di `apps/web/src/chat/` dengan stylesheet sendiri `chat.css` (prefix `.ai-`). Semua 26 komponen dan state-nya bisa dilihat di `/dev/komponen` (hanya mode development, berlabel "data contoh"). Bentuk dan perilakunya mengikuti UI SDK shadcn.io, ditulis ulang dengan React dan CSS biasa.

**Aturan data.** Komponen hanya muncul bila datanya benar-benar tercatat: reasoning bila provider mengirimnya, persentase context bila kapasitas model diketahui, angka perkiraan diberi kata "sekitar". Tidak ada kontrol yang tidak berfungsi.

**Panel dan transkrip**

- Header chat: padding 10px 16px, border bawah `--color-border`, hint 12px `--color-ink-tertiary`.
- Message scroller: pertanyaan baru ditempatkan dekat atas (48px giliran sebelumnya tetap terlihat), mengikuti jawaban selama pembaca ada di ujung, berhenti begitu ia menggulir ke atas, dan menyediakan pill "Ke pesan terbaru".
- Chat kosong menggulir sebagai satu halaman: avatar agent 52px dengan halo `--color-accent-soft`, sapaan dengan nama agent dalam serif italic, saran permintaan dua kolom (satu kolom di mobile).
- Baris asisten: avatar 30px (24px di mobile) radius `--radius-m` (nada oranye memakai `--color-accent-text` agar inisial lolos AA), kolom maksimal 680px, nama 14px weight 600, tag model pill muted 11px.
- Jawaban tanpa bubble, 14px line-height 1.55, dirender sebagai Markdown GFM: heading maksimal 15px weight 600, link `--color-accent-text` bergaris bawah, inline code mono di `--color-surface-muted`, code block dan tabel bergulir horizontal di dalam kotaknya. HTML mentah tidak dirender.
- Bubble pengguna: latar `--color-ink`, teks putih, radius `18px 18px 4px 18px`, maksimal 520px. Lampiran tampil sebagai chip di atasnya.
- Marker: teks 12px `--color-ink-secondary`, varian separator dengan garis `--color-border` di kedua sisi. Dipakai untuk hari, pergantian mode, status run, dan checkpoint.
- Checkpoint: separator dengan "Pulihkan ke sini" di setiap giliran selain yang terakhir. Konfirmasi wajib menyebut bahwa file workspace dan aksi yang sudah dijalankan tidak berubah.
- Message branch: "‹ 1 dari 2 ›" pada pesan yang punya versi. Retry dan ubah pesan membuat versi baru, tidak menimpa. Pindah versi dikunci selama agent bekerja atau menunggu persetujuan.

**Respons agent**

- Baris trace adalah primitif untuk semua yang bisa dibuka (reasoning, tool, chain of thought, task, subagent, plan, queue, sources, stack trace): ikon 14px, judul 13px, status di kanan (turun ke bawah bila sempit), chevron. Tanpa isi berarti teks biasa; dengan isi berarti tombol dengan `aria-expanded`. Isi dibuka dengan garis 1px `--color-border` di kiri.
- Status selalu berupa ikon dan teks: berjalan, selesai, gagal, menunggu persetujuan, ditolak, kedaluwarsa, dihentikan. Yang sedang berjalan memakai shimmer pada judul.
- Urutan dalam satu respons: status run, plan, queue, chain of thought (tool dikelompokkan per task, reasoning dan sandbox run di dalamnya), subagent, galat, konfirmasi, jawaban, file tree, commit, sources, canvas, artifact.
- Kartu (`.ai-card`): border `--color-border`, radius `--radius-m`, kepala berisi ikon, judul 13px, deskripsi 12px, dan aksi. Border `--color-warning` hanya untuk konfirmasi yang menunggu, `--color-error` untuk galat.
- Terminal, kode, dan patch: mono 12px di `--color-background`, tinggi maksimal 200-280px dengan scroll internal. Baris diff memakai tint hijau/merah 12% plus tanda + dan -.
- Canvas: graf baca-saja satu run, tinggi 320px, geser dengan drag atau tombol panah, zoom dengan tombol, +/-, pinch, atau Ctrl+scroll, `0` untuk pas ke layar. Daftar node tersedia untuk pembaca layar.
- Web preview: bar berisi muat ulang, alamat (hanya baca), desktop, ponsel, dan buka tab baru. Tidak ada tombol maju/mundur atau console karena frame-nya lintas origin.

**Composer (prompt input)**

- Kartu putih radius `--radius-l`, `--shadow-raise`, fokus `--focus-ring`: chip lampiran, textarea yang tumbuh sampai 180px, lalu bar berisi tombol tambah bulat, pemilih model, mode, reasoning (hanya bila model punya pilihan), indikator context, dan tombol kirim bulat ink yang menjadi tombol berhenti selama agent bekerja.
- Enter mengirim, Shift+Enter baris baru, `@` memilih artifact, file bisa ditempel atau dilepas ke panel.
- Kontrol kecil (32-40px) diperluas area sentuhnya; di perangkat sentuh tingginya 44px.

## 6. Motion dan aksesibilitas

- Transisi menyebut properti secara eksplisit; jangan pakai `transition: all`. Hover hanya di dalam `@media (hover: hover)`.
- Hero landing satu-satunya tempat dengan motion 3D: field gelembung chat (bentuk logo) di `HeroField.tsx`, canvas 2D dengan proyeksi perspektif buatan sendiri, berputar pelan dan miring mengikuti pointer. Garis ink maksimal alpha 0.25, sekitar 10% gelembung oranye sebagai satu aksen. Field di-mask memudar di bawah headline agar kontras teks tetap penuh. Stage produk miring ke belakang (rotateX maks 22deg, 12deg di mobile) lalu rata saat di-scroll masuk. Keduanya berhenti saat offscreen atau tab tersembunyi, dan mati total di `prefers-reduced-motion`. Jangan pakai motion 3D di dashboard, auth, atau docs.
- Gerakan menghormati `prefers-reduced-motion`: animasi pesan, dot mengetik, dan scale tekan dimatikan.
- Shimmer dan spinner status mati di `prefers-reduced-motion`; teks status tetap terbaca.
- Semua kontrol interaktif bisa dijangkau keyboard dan punya nama aksesibel. Fokus terlihat dengan `--focus-ring`.
- Layout harus tetap terbaca di 320px dan zoom 200%: tidak ada scroll horizontal, teks penting tidak terpotong tanpa cara membukanya.
- Dialog pengaturan memakai `overscroll-behavior: contain`, bisa ditutup dengan Escape dan klik backdrop, dan fokus kembali ke pemicu.

## 7. Constraints

- Hanya token di dokumen ini. Nilai hex baru harus ditambahkan ke `:root` dan didokumentasikan di sini.
- Jangan pakai warna krem lama atau menurunkan kontras teks kecil demi meniru nilai abu Pencil yang tidak lolos AA.
- Jangan tambah kontrol, menu, atau link yang belum berfungsi, termasuk item sidebar dan menu lampiran yang belum ada backend-nya.
- Jangan buat statistik, testimoni, logo pelanggan, atau klaim kepatuhan yang tidak bisa dibuktikan dari produk.
- Copy memakai Bahasa Indonesia dan menyebut aksi serta objeknya, misalnya "Buat API key" dan "Salin perintah".
- Perubahan token dilakukan di `styles.css` dan dokumen ini pada perubahan yang sama.
