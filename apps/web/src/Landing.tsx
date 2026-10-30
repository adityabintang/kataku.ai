import {
  ArrowRight,
  BarChart3,
  Code2,
  Image,
  KeyRound,
  Lock,
  PenLine,
  Send,
  Server,
  ShieldCheck,
  Sparkles,
  Users,
} from "lucide-react";
import { useState } from "react";
import Brand from "./Brand";
import LogoMark from "./LogoMark";

type Props = {
  onLogin: () => void;
  onRegister: () => void;
  onDocs: () => void;
};

const navItems = [
  { href: "#cara-kerja", label: "Cara kerja" },
  { href: "#kemampuan", label: "Kemampuan agent" },
  { href: "#channel", label: "Telegram & pairing" },
  { href: "#ruang-kerja", label: "Ruang kerja tim" },
] as const;

function Eyebrow({ children }: { children: string }) {
  return (
    <p className="eyebrow">
      <span className="eyebrow-dot" aria-hidden="true" />
      {children}
    </p>
  );
}

function SectionHeader({ eyebrow, title, note }: { eyebrow: string; title: string; note: string }) {
  return (
    <div className="section-head">
      <div className="section-title-block">
        <Eyebrow>{eyebrow}</Eyebrow>
        <h2>{title}</h2>
      </div>
      <p className="section-note">{note}</p>
    </div>
  );
}

export default function Landing({ onLogin, onRegister, onDocs }: Props) {
  const [menuOpen, setMenuOpen] = useState(false);
  const close = () => setMenuOpen(false);

  return (
    <div className="landing" id="top">
      <div className="topbar">
        <div className="topbar-in">
          <Brand href="#top" />
          <button
            type="button"
            className="ghost menu-btn"
            aria-expanded={menuOpen}
            aria-controls="landing-nav"
            onClick={() => setMenuOpen((v) => !v)}
          >
            {menuOpen ? "Tutup" : "Menu"}
          </button>
          <nav id="landing-nav" className={menuOpen ? "open" : undefined} aria-label="Utama">
            {navItems.map((item) => (
              <a key={item.href} href={item.href} onClick={close}>
                {item.label}
              </a>
            ))}
            <a
              href="/docs"
              onClick={(e) => {
                e.preventDefault();
                close();
                onDocs();
              }}
            >
              Docs
            </a>
          </nav>
          <div className="topbar-actions">
            <button type="button" className="ghost" onClick={onLogin}>
              Masuk
            </button>
            <button type="button" className="primary" onClick={onRegister}>
              Buat akun
            </button>
          </div>
        </div>
      </div>

      <header className="hero wrap">
        <div className="hero-copy">
          <Eyebrow>AI AGENT WORKSPACE · PROVIDER CUSTOM</Eyebrow>
          <h1>Agent yang bekerja di dashboard, dan tetap bisa dihubungi dari Telegram.</h1>
          <p className="hero-sub">
            kataku.ai adalah ruang kerja untuk menjalankan beberapa agent AI. Setiap agent punya
            identitas, model, tools, skills, dan ingatannya sendiri. Percakapan yang dimulai di
            dashboard bisa dilanjutkan dari Telegram, dan sebaliknya.
          </p>
          <div className="hero-cta">
            <button type="button" className="primary" onClick={onRegister}>
              Buat akun dan agent pertama
            </button>
            <a className="button-link secondary" href="#cara-kerja">
              Lihat cara kerjanya
            </a>
          </div>
          <p className="byok-note">
            <KeyRound size={14} aria-hidden="true" />
            Biaya model memakai provider dan kunci API milikmu sendiri, terenkripsi per organisasi.
          </p>
        </div>

        <div className="preview" role="img" aria-label="Contoh tampilan dashboard kataku.ai">
          <div className="preview-bar">
            <span className="dot" aria-hidden="true" />
            <span className="dot" aria-hidden="true" />
            <span className="dot" aria-hidden="true" />
            <span>dashboard kataku.ai</span>
            <span className="demo-pill">contoh tampilan</span>
          </div>
          <div className="preview-body">
            <div className="preview-side">
              <span className="side-label">AGENT KAMU</span>
              <div className="preview-agent active">
                <span className="monogram accent" aria-hidden="true">
                  PP
                </span>
                <span>
                  Penulis Produk
                  <small>provider custom · diatur di panel</small>
                </span>
              </div>
              <div className="preview-agent">
                <span className="monogram" aria-hidden="true">
                  AL
                </span>
                <span>
                  Analis Laporan
                  <small>memory terpisah</small>
                </span>
              </div>
              <div className="preview-conversations">
                <span className="side-label">PERCAKAPAN TERAKHIR</span>
                <p>Caption peluncuran, aktif</p>
              </div>
            </div>
            <div className="preview-chat">
              <div className="msg user">Buatkan tiga pilihan caption untuk peluncuran besok.</div>
              <div className="msg assistant">
                Berikut tiga pilihan dengan nada berbeda. Pilihan kedua paling singkat untuk
                Telegram, pilihan ketiga menyisakan ruang untuk tautan.
                <span className="msg-chips">
                  <span className="chip">tool selesai</span>
                  <span className="chip">memory diperbarui</span>
                </span>
              </div>
              <div className="msg user">Pakai pilihan kedua, kirim sebagai pengingat jam 9.</div>
            </div>
            <div className="preview-panel">
              <div className="panel-group">
                <h4>Channel</h4>
                <span className="chip accent">
                  <Send size={11} aria-hidden="true" />
                  Telegram terhubung
                </span>
              </div>
              <div className="panel-group">
                <h4>Skills agent ini</h4>
                <ul className="dot-list">
                  <li>
                    <span className="list-dot" aria-hidden="true" />
                    <code>/caption-produk</code>
                  </li>
                  <li>
                    <span className="list-dot" aria-hidden="true" />
                    <code>/ringkas-laporan</code>
                  </li>
                </ul>
              </div>
              <div className="panel-group">
                <h4>Memory</h4>
                <ul className="dot-list text">
                  <li>
                    <span className="list-dot" aria-hidden="true" />
                    Nada brand: hangat, langsung
                  </li>
                  <li>
                    <span className="list-dot" aria-hidden="true" />
                    Pengingat: home channel
                  </li>
                </ul>
              </div>
            </div>
          </div>
        </div>
        <p className="preview-caption">
          Contoh tampilan dan percakapan untuk menjelaskan produk. Bukan tangkapan layar pengguna
          nyata.
        </p>
      </header>

      <main>
        <section className="section" id="cara-kerja">
          <div className="wrap">
            <SectionHeader
              eyebrow="01 · CARA KERJA"
              title="Satu agent, dua tempat berbicara."
              note="Tidak ada riwayat terpisah untuk dashboard dan Telegram. Keduanya membuka percakapan yang sama, untuk agent yang sama."
            />
            <div className="steps">
              <div className="step-list">
                <div className="step-row">
                  <span className="step-num">01</span>
                  <div>
                    <h3>Buat agent dengan identitasnya sendiri</h3>
                    <p>
                      Beri nama, tulis system prompt, pilih model, dan pasang kunci API
                      organisasimu. Agent lain di ruang kerja yang sama tidak memakai identitas itu.
                    </p>
                  </div>
                </div>
                <div className="step-row">
                  <span className="step-num">02</span>
                  <div>
                    <h3>Pasang skills dan memory per agent</h3>
                    <p>
                      Skills adalah instruksi tambahan yang dipanggil dengan perintah seperti{" "}
                      <code>/caption-produk</code>. Memory menyimpan catatan agent itu saja, bukan
                      campuran semua agent.
                    </p>
                  </div>
                </div>
                <div className="step-row">
                  <span className="step-num">03</span>
                  <div>
                    <h3>Hubungkan Telegram, lanjutkan di mana saja</h3>
                    <p>
                      Satu bot Telegram untuk satu agent. Mulai dari dashboard, balas dari Telegram,
                      atau jadwalkan pesan proaktif ke home channel. Perintah <code>/new</code>,{" "}
                      <code>/stop</code>, <code>/status</code>, dan <code>/retry</code> bekerja di
                      kedua tempat.
                    </p>
                  </div>
                </div>
              </div>
              <aside className="step-visual" aria-label="Alur percakapan lintas tempat">
                <h4>Alur percakapan yang sama</h4>
                <div className="flow-line">
                  <div className="flow-node">
                    <span className="flow-label">DASHBOARD</span>
                    <p>“Siapkan ringkasan laporan penjualan minggu ini.”</p>
                  </div>
                  <div className="flow-node">
                    <span className="flow-label accent">
                      TELEGRAM · AGENT YANG SAMA, PERCAKAPAN YANG SAMA
                    </span>
                    <p>“Kirim versi singkatnya saja.”</p>
                  </div>
                  <div className="flow-node">
                    <span className="flow-label">BALASAN KEMBALI KE DASHBOARD</span>
                    <p>Percakapan dan memory tersinkron otomatis.</p>
                  </div>
                  <div className="flow-node">
                    <span className="flow-label">PESAN TERJADWAL</span>
                    <p>Pengingat terkirim ke home channel pada jam yang kamu atur.</p>
                  </div>
                </div>
              </aside>
            </div>
          </div>
        </section>

        <section className="section compact-top" id="kemampuan">
          <div className="wrap">
            <SectionHeader
              eyebrow="02 · KEMAMPUAN AGENT"
              title="Agent dibentuk untuk pekerjaan yang spesifik."
              note="Empat kegunaan awal kataku.ai. Tools dan bentuk keluaran tiap kegunaan masih difinalkan."
            />
            <div className="usecases">
              <article className="usecase">
                <span className="icon-wrap" aria-hidden="true">
                  <PenLine size={18} />
                </span>
                <div className="usecase-text">
                  <h3>Copywriting</h3>
                  <p>
                    Agent penulis dengan nada brand yang disimpan sebagai memory. Minta beberapa
                    pilihan, pilih satu, jadwalkan sebagai pengingat.
                  </p>
                </div>
                <div className="sample">
                  <p>“Tiga pilihan caption, satu yang paling singkat untuk Telegram.”</p>
                  <p className="cmd-row">
                    <code>/caption-produk</code>
                    <span>dipanggil dari dashboard atau Telegram</span>
                  </p>
                </div>
              </article>
              <article className="usecase">
                <span className="icon-wrap" aria-hidden="true">
                  <BarChart3 size={18} />
                </span>
                <div className="usecase-text">
                  <h3>Analisis laporan</h3>
                  <p>
                    Agent analis membaca konteks yang kamu berikan, lalu membantu merangkum dan
                    membandingkan. Memory-nya terpisah dari agent penulis.
                  </p>
                </div>
                <div className="sample">
                  <p>“Ringkas penjualan minggu ini vs minggu lalu.”</p>
                  <p className="cmd-row">
                    <code>/ringkasan</code>
                    <span>dipanggil dari dashboard atau Telegram</span>
                  </p>
                </div>
              </article>
              <article className="usecase">
                <span className="icon-wrap" aria-hidden="true">
                  <Image size={18} />
                </span>
                <div className="usecase-text">
                  <h3>Generate media</h3>
                  <p>
                    Agent media disiapkan untuk pekerjaan gambar dan video. Bentuk tools untuk
                    kegunaan ini masih dalam pembahasan produk.
                  </p>
                </div>
                <div className="sample">
                  <p>“Kembangkan mockup hero dengan arah art direction ini.”</p>
                  <p className="cmd-row">
                    <code>segera</code>
                    <span>dipanggil dari dashboard atau Telegram</span>
                  </p>
                </div>
              </article>
              <article className="usecase">
                <span className="icon-wrap" aria-hidden="true">
                  <Code2 size={18} />
                </span>
                <div className="usecase-text">
                  <h3>Koding</h3>
                  <p>
                    Agent koding dengan system prompt dan skills teknisnya sendiri, bisa diperintah
                    dari dashboard maupun channel yang sudah terhubung.
                  </p>
                </div>
                <div className="sample">
                  <p>“Perbaiki regression di modul auth, siapkan patch.”</p>
                  <p className="cmd-row">
                    <code>/fix</code>
                    <span>dipanggil dari dashboard atau Telegram</span>
                  </p>
                </div>
              </article>
            </div>
            <p className="section-footnote">
              <Sparkles size={14} aria-hidden="true" />
              Memisahkan identitas, skills, dan memory membuat instruksi satu pekerjaan tidak bocor
              ke pekerjaan lain.
            </p>
          </div>
        </section>

        <section className="section security" id="channel">
          <div className="wrap security-grid">
            <div className="security-copy">
              <div className="section-title-block">
                <Eyebrow>03 · TELEGRAM &amp; PAIRING</Eyebrow>
                <h2>Orang asing tidak dilayani. Itu disengaja.</h2>
              </div>
              <p className="security-sub">
                Channel eksternal memakai default-deny. Pengirim yang belum diizinkan tidak mendapat
                layanan agent, walaupun bot-nya bisa ditemukan.
              </p>
              <ul className="security-points">
                <li>
                  <span className="security-dot" aria-hidden="true" />
                  <p>
                    <strong>Harus punya akun kataku.ai</strong>
                    Identitas Telegram tertaut ke akun, tidak ada pengirim anonim.
                  </p>
                </li>
                <li>
                  <span className="security-dot" aria-hidden="true" />
                  <p>
                    <strong>Pairing disetujui dari dashboard</strong>
                    Bukan dari bot, bukan dari terminal.
                  </p>
                </li>
                <li>
                  <span className="security-dot" aria-hidden="true" />
                  <p>
                    <strong>Izin bisa dicabut</strong>
                    Akses channel diatur per agent dan per pengguna dari panel settings.
                  </p>
                </li>
                <li>
                  <span className="security-dot" aria-hidden="true" />
                  <p>
                    <strong>Data per organisasi terpisah</strong>
                    Agent, channel, dan memory berada di dalam satu organisasi.
                  </p>
                </li>
              </ul>
            </div>
            <aside className="pairing" aria-label="Urutan pairing Telegram">
              <h3>Urutan pairing</h3>
              <ol className="pairing-steps">
                <li>
                  <span className="pairing-num" aria-hidden="true">
                    1
                  </span>
                  <p>
                    Pengirim yang belum dikenal mengirim DM ke bot dan menerima kode sekali pakai.
                  </p>
                </li>
                <li>
                  <span className="pairing-num" aria-hidden="true">
                    2
                  </span>
                  <p>
                    Pemilik membuka panel Telegram channel di dashboard dan menyetujui kode itu
                    dengan Approve pairing.
                  </p>
                </li>
                <li>
                  <span className="pairing-num" aria-hidden="true">
                    3
                  </span>
                  <p>
                    Setelah disetujui, percakapan Telegram dan dashboard menjadi satu riwayat untuk
                    agent tersebut.
                  </p>
                </li>
              </ol>
              <p className="allowlist-note">
                <ShieldCheck size={14} aria-hidden="true" />
                Allowlist tetap tersedia untuk ID pengirim yang sudah dikenal, dan tetap wajib
                tertaut ke akun.
              </p>
            </aside>
          </div>
        </section>

        <section className="section" id="ruang-kerja">
          <div className="wrap workspace-grid">
            <div className="workspace-copy">
              <div className="section-title-block">
                <Eyebrow>04 · RUANG KERJA TIM</Eyebrow>
                <h2>Ruang kerja milikmu, atau milik timmu.</h2>
              </div>
              <p className="workspace-sub">
                Setiap akun dimulai dengan organisasinya sendiri. Pemilik organisasi bisa mengundang
                anggota lewat email, dan undangan berlaku satu hari.
              </p>
            </div>
            <div className="team-grid">
              <article className="team-card">
                <span className="icon-wrap small" aria-hidden="true">
                  <Users size={16} />
                </span>
                <div>
                  <h3>Owner dan Member</h3>
                  <p>Hanya dua peran di tahap ini, supaya izin mudah dipahami.</p>
                </div>
              </article>
              <article className="team-card">
                <span className="icon-wrap small" aria-hidden="true">
                  <Lock size={16} />
                </span>
                <div>
                  <h3>Agent tetap privat milik pembuatnya</h3>
                  <p>Walaupun berada dalam organisasi yang sama.</p>
                </div>
              </article>
              <article className="team-card">
                <span className="icon-wrap small" aria-hidden="true">
                  <KeyRound size={16} />
                </span>
                <div>
                  <h3>Provider model custom</h3>
                  <p>
                    Isi nama provider, ID model, URL, dan kunci API tanpa mengubah cara agent
                    bekerja.
                  </p>
                </div>
              </article>
              <article className="team-card">
                <span className="icon-wrap small" aria-hidden="true">
                  <Server size={16} />
                </span>
                <div>
                  <h3>Self-host atau managed</h3>
                  <p>Dari codebase yang sama, sesuai rencana produk saat ini.</p>
                </div>
              </article>
            </div>
          </div>
        </section>

        <section className="cta-section wrap">
          <div className="cta-card">
            <LogoMark className="cta-mark" inverse aria-hidden="true" focusable="false" />
            <h2>Mulai dari satu agent yang benar-benar kamu kenal.</h2>
            <p>
              Buat akun, beri agent itu nama dan identitas, pasang kunci API organisasimu, lalu
              kirim pesan pertama dari dashboard.
            </p>
            <button type="button" className="cta-button" onClick={onRegister}>
              Buat akun dan agent pertama
              <ArrowRight size={16} aria-hidden="true" />
            </button>
          </div>
        </section>
      </main>

      <footer className="site">
        <div className="wrap">
          <div className="footer-top">
            <Brand href="#top" />
            <nav aria-label="Footer">
              {navItems.map((item) => (
                <a key={item.href} href={item.href}>
                  {item.label}
                </a>
              ))}
              <a
                href="/docs"
                onClick={(e) => {
                  e.preventDefault();
                  onDocs();
                }}
              >
                Docs
              </a>
            </nav>
          </div>
          <div className="footer-mid">
            <p>
              kataku.ai adalah proyek yang berdiri sendiri. Masuk atau buat akun untuk membuka
              dashboard.
            </p>
            <div className="footer-actions">
              <button type="button" className="secondary" onClick={onLogin}>
                Masuk ke dashboard
              </button>
              <button type="button" className="primary" onClick={onRegister}>
                Buat akun
              </button>
            </div>
          </div>
          <div className="footer-bottom">
            <p>© 2026 kataku.ai. Agent AI di dashboard dan Telegram.</p>
            <p>Bahasa Indonesia</p>
          </div>
        </div>
      </footer>
    </div>
  );
}
