import {
  ArrowUp,
  BarChart3,
  Check,
  Code2,
  Image,
  KeyRound,
  Lock,
  Menu,
  PenLine,
  Send,
  Server,
  ShieldCheck,
  Users,
  X,
} from "lucide-react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import Brand from "./Brand";
import HeroField from "./HeroField";
import "./landing.css";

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

const useCases = [
  {
    id: "copywriting",
    label: "Copywriting",
    icon: PenLine,
    status: "tersedia",
    summary:
      "Agent penulis dengan nada brand yang disimpan sebagai memory. Minta beberapa pilihan, pilih satu, lalu jadwalkan sebagai pengingat.",
    prompt: "Tiga pilihan caption, satu yang paling singkat untuk Telegram.",
    command: "/caption-produk",
    reply:
      "Tiga pilihan dengan nada hangat dan langsung. Pilihan kedua paling singkat, cocok untuk Telegram.",
    memory: "Nada brand: hangat, langsung",
  },
  {
    id: "analisis",
    label: "Analisis laporan",
    icon: BarChart3,
    status: "tersedia",
    summary:
      "Agent analis membaca konteks yang kamu berikan, lalu membantu merangkum dan membandingkan. Memory-nya terpisah dari agent penulis.",
    prompt: "Ringkas penjualan minggu ini dibanding minggu lalu.",
    command: "/ringkasan",
    reply:
      "Ringkasan disusun dari file yang kamu lampirkan. Perbandingan per kategori ada di tabel kedua.",
    memory: "Format laporan: tabel lalu poin",
  },
  {
    id: "media",
    label: "Generate media",
    icon: Image,
    status: "segera",
    summary:
      "Agent media disiapkan untuk pekerjaan gambar dan video. Bentuk tools untuk kegunaan ini masih dalam pembahasan produk.",
    prompt: "Kembangkan mockup hero dengan arah art direction ini.",
    command: null,
    reply: null,
    memory: null,
  },
  {
    id: "koding",
    label: "Koding",
    icon: Code2,
    status: "tersedia",
    summary:
      "Agent koding dengan system prompt dan skills teknisnya sendiri, bisa diperintah dari dashboard maupun channel yang sudah terhubung.",
    prompt: "Perbaiki regression di modul auth, siapkan patch.",
    command: "/fix",
    reply: "Patch disiapkan di workspace. Perubahan menunggu persetujuanmu sebelum diterapkan.",
    memory: "Stack: TypeScript, Hono",
  },
] as const;

const flow = [
  { where: "Dashboard", text: "“Siapkan ringkasan laporan penjualan minggu ini.”" },
  { where: "Telegram", text: "“Kirim versi singkatnya saja.”", accent: true },
  { where: "Kembali ke dashboard", text: "Balasan dan memory sudah ada di riwayat yang sama." },
  { where: "Pesan terjadwal", text: "Pengingat terkirim ke home channel pada jam yang kamu atur." },
];

function UseCaseTabs() {
  const [active, setActive] = useState(0);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const current = useCases[active];
  const Icon = current.icon;

  function onKey(e: KeyboardEvent<HTMLDivElement>) {
    const last = useCases.length - 1;
    let next = active;
    if (e.key === "ArrowDown" || e.key === "ArrowRight") next = active === last ? 0 : active + 1;
    else if (e.key === "ArrowUp" || e.key === "ArrowLeft") next = active === 0 ? last : active - 1;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = last;
    else return;
    e.preventDefault();
    setActive(next);
    tabs.current[next]?.focus();
  }

  return (
    <div className="lp-usecases">
      <div className="lp-tablist" role="tablist" aria-label="Kegunaan agent" onKeyDown={onKey}>
        {useCases.map((u, i) => {
          const TabIcon = u.icon;
          return (
            <button
              key={u.id}
              ref={(el) => {
                tabs.current[i] = el;
              }}
              type="button"
              role="tab"
              id={`tab-${u.id}`}
              aria-selected={i === active}
              aria-controls={`panel-${u.id}`}
              tabIndex={i === active ? 0 : -1}
              className="lp-tab"
              onClick={() => setActive(i)}
            >
              <TabIcon size={18} aria-hidden="true" />
              <span>{u.label}</span>
              {u.status === "segera" && <span className="lp-tag">segera</span>}
            </button>
          );
        })}
      </div>

      <div
        className="lp-tabpanel"
        role="tabpanel"
        id={`panel-${current.id}`}
        aria-labelledby={`tab-${current.id}`}
        key={current.id}
      >
        <div className="lp-tabpanel-copy">
          <span className="lp-tabpanel-icon" aria-hidden="true">
            <Icon size={20} />
          </span>
          <h3>{current.label}</h3>
          <p>{current.summary}</p>
        </div>
        <div className="lp-mini-chat" aria-label={`Contoh percakapan ${current.label}`}>
          <div className="lp-bubble user">
            {current.command && <code>{current.command}</code>} {current.prompt}
          </div>
          {current.reply ? (
            <div className="lp-mini-reply">
              <span className="lp-avatar sm" aria-hidden="true">
                {current.label.slice(0, 2).toUpperCase()}
              </span>
              <div>
                <p>{current.reply}</p>
                <span className="lp-chip">
                  <span className="lp-chip-dot ok" aria-hidden="true" />
                  memory: {current.memory}
                </span>
              </div>
            </div>
          ) : (
            <p className="lp-mini-pending">
              Belum tersedia. Tools dan bentuk keluaran untuk kegunaan ini masih difinalkan.
            </p>
          )}
          <p className="lp-mini-foot">Bisa dipanggil dari dashboard atau Telegram</p>
        </div>
      </div>
    </div>
  );
}

/** Tilts the product stage back in 3D and lays it flat as it scrolls into view. */
function useScrollTilt() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let raf = 0;
    const update = () => {
      raf = 0;
      const rect = el.getBoundingClientRect();
      const vh = window.innerHeight;
      // 1 when the stage top sits at the viewport bottom, 0 once it reaches 25% from the top.
      const progress = Math.max(0, Math.min(1, (rect.top - vh * 0.25) / (vh * 0.75)));
      el.style.setProperty("--tilt", progress.toFixed(3));
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, []);
  return ref;
}

function ProductStage() {
  const tiltRef = useScrollTilt();
  return (
    <div className="lp-stage-3d" ref={tiltRef}>
      <div className="lp-stage">
        <div className="lp-app" role="img" aria-label="Contoh tampilan dashboard kataku.ai">
          <div className="lp-app-side" aria-hidden="true">
            <span className="lp-app-label">Agent kamu</span>
            <div className="lp-app-agent active">
              <span className="lp-avatar accent">PP</span>
              <span>
                Penulis Produk
                <small>provider custom</small>
              </span>
            </div>
            <div className="lp-app-agent">
              <span className="lp-avatar">AL</span>
              <span>
                Analis Laporan
                <small>memory terpisah</small>
              </span>
            </div>
            <span className="lp-app-label">Percakapan</span>
            <span className="lp-app-conv active">Caption peluncuran</span>
            <span className="lp-app-conv">Ringkasan minggu ke-3</span>
            <span className="lp-app-conv">Draf email mitra</span>
          </div>
          <div className="lp-app-chat" aria-hidden="true">
            <div className="lp-app-head">
              <strong>Penulis Produk</strong>
              <span>Percakapan yang sama di dashboard dan Telegram</span>
            </div>
            <div className="lp-app-thread">
              <div className="lp-bubble user">
                Buatkan tiga pilihan caption untuk peluncuran besok.
              </div>
              <div className="lp-mini-reply">
                <span className="lp-avatar accent sm">PP</span>
                <div>
                  <p className="lp-reply-name">Penulis Produk</p>
                  <p>
                    Berikut tiga pilihan dengan nada berbeda. Pilihan kedua paling singkat untuk
                    Telegram, pilihan ketiga menyisakan ruang untuk tautan.
                  </p>
                  <span className="lp-chips">
                    <span className="lp-chip">
                      <span className="lp-chip-dot ok" />
                      tool selesai
                    </span>
                    <span className="lp-chip">
                      <span className="lp-chip-dot ok" />
                      memory diperbarui
                    </span>
                  </span>
                </div>
              </div>
            </div>
            <div className="lp-app-composer">
              <span>Tulis pesan ke Penulis Produk...</span>
              <span className="lp-app-composer-bar">
                <span className="lp-chip">model milikmu</span>
                <span className="lp-send">
                  <ArrowUp size={14} />
                </span>
              </span>
            </div>
          </div>
        </div>

        <div className="lp-telegram" aria-hidden="true">
          <div className="lp-telegram-head">
            <Send size={13} />
            <span>Telegram · Penulis Produk</span>
          </div>
          <div className="lp-tg-msg me">Pakai pilihan kedua, kirim sebagai pengingat jam 9.</div>
          <div className="lp-tg-msg">Siap. Pengingat dijadwalkan ke home channel pukul 09.00.</div>
        </div>
      </div>
    </div>
  );
}

export default function Landing({ onLogin, onRegister, onDocs }: Props) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const close = () => setMenuOpen(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: globalThis.KeyboardEvent) => e.key === "Escape" && setMenuOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [menuOpen]);

  const docsLink = (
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
  );

  return (
    <div className="lp" id="top">
      <div className="lp-nav" data-scrolled={scrolled || menuOpen || undefined}>
        <div className="lp-nav-in">
          <Brand href="#top" />
          <nav
            id="lp-menu"
            className="lp-links"
            data-open={menuOpen || undefined}
            aria-label="Utama"
          >
            {navItems.map((item) => (
              <a key={item.href} href={item.href} onClick={close}>
                {item.label}
              </a>
            ))}
            {docsLink}
            <span className="lp-links-actions">
              <button type="button" className="secondary" onClick={onLogin}>
                Masuk
              </button>
            </span>
          </nav>
          <div className="lp-nav-actions">
            <button type="button" className="ghost lp-login" onClick={onLogin}>
              Masuk
            </button>
            <button type="button" className="primary" onClick={onRegister}>
              Buat akun
            </button>
            <button
              type="button"
              className="ghost lp-menu-btn"
              aria-expanded={menuOpen}
              aria-controls="lp-menu"
              aria-label={menuOpen ? "Tutup menu" : "Buka menu"}
              onClick={() => setMenuOpen((v) => !v)}
            >
              {menuOpen ? (
                <X size={20} aria-hidden="true" />
              ) : (
                <Menu size={20} aria-hidden="true" />
              )}
            </button>
          </div>
        </div>
      </div>

      <header className="lp-hero">
        <HeroField />
        <div className="lp-wrap lp-hero-copy">
          <h1>
            Agent yang bekerja di dashboard, dan tetap bisa <em>dihubungi dari Telegram.</em>
          </h1>
          <p className="lp-lede">
            kataku.ai adalah ruang kerja untuk menjalankan beberapa agent AI. Setiap agent punya
            identitas, model, tools, skills, dan ingatannya sendiri. Percakapan yang dimulai di
            dashboard bisa dilanjutkan dari Telegram, dan sebaliknya.
          </p>
          <div className="lp-hero-cta">
            <button type="button" className="primary lp-btn-lg" onClick={onRegister}>
              Buat akun dan agent pertama
            </button>
            <a className="button-link secondary lp-btn-lg" href="#cara-kerja">
              Lihat cara kerjanya
            </a>
          </div>
          <p className="lp-byok">
            <KeyRound size={14} aria-hidden="true" />
            Biaya model memakai provider dan kunci API milikmu sendiri, terenkripsi per organisasi.
          </p>
        </div>
        <div className="lp-wrap lp-wide">
          <ProductStage />
          <p className="lp-caption">
            Contoh tampilan dan percakapan untuk menjelaskan produk, bukan tangkapan layar pengguna
            nyata.
          </p>
        </div>
      </header>

      <main>
        <section className="lp-section" id="cara-kerja" aria-labelledby="cara-kerja-title">
          <div className="lp-wrap lp-split">
            <div className="lp-split-head">
              <span className="lp-kicker">Cara kerja</span>
              <h2 id="cara-kerja-title">
                Satu agent, <em>dua tempat</em> berbicara.
              </h2>
              <p className="lp-note">
                Tidak ada riwayat terpisah untuk dashboard dan Telegram. Keduanya membuka percakapan
                yang sama, untuk agent yang sama.
              </p>
            </div>
            <ol className="lp-steps">
              <li>
                <span className="lp-num" aria-hidden="true">
                  01
                </span>
                <div>
                  <h3>Buat agent dengan identitasnya sendiri</h3>
                  <p>
                    Beri nama, tulis system prompt, pilih model, dan pasang kunci API organisasimu.
                    Agent lain di ruang kerja yang sama tidak memakai identitas itu.
                  </p>
                </div>
              </li>
              <li>
                <span className="lp-num" aria-hidden="true">
                  02
                </span>
                <div>
                  <h3>Pasang skills dan memory per agent</h3>
                  <p>
                    Skills adalah instruksi tambahan yang dipanggil dengan perintah seperti{" "}
                    <code>/caption-produk</code>. Memory menyimpan catatan agent itu saja, bukan
                    campuran semua agent.
                  </p>
                </div>
              </li>
              <li>
                <span className="lp-num" aria-hidden="true">
                  03
                </span>
                <div>
                  <h3>Hubungkan Telegram, lanjutkan di mana saja</h3>
                  <p>
                    Satu bot Telegram untuk satu agent. Perintah <code>/new</code>,{" "}
                    <code>/stop</code>, <code>/status</code>, dan <code>/retry</code> bekerja di
                    dashboard maupun Telegram.
                  </p>
                </div>
              </li>
            </ol>
          </div>
          <div className="lp-wrap">
            <ol className="lp-flow" aria-label="Alur satu percakapan lintas tempat">
              {flow.map((f) => (
                <li key={f.where} data-accent={f.accent || undefined}>
                  <span className="lp-flow-where">{f.where}</span>
                  <p>{f.text}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section className="lp-section lp-tinted" id="kemampuan" aria-labelledby="kemampuan-title">
          <div className="lp-wrap">
            <div className="lp-head-row">
              <div>
                <span className="lp-kicker">Kemampuan agent</span>
                <h2 id="kemampuan-title">
                  Dibentuk untuk pekerjaan yang <em>spesifik.</em>
                </h2>
              </div>
              <p className="lp-note">
                Empat kegunaan awal kataku.ai. Memisahkan identitas, skills, dan memory membuat
                instruksi satu pekerjaan tidak bocor ke pekerjaan lain.
              </p>
            </div>
            <UseCaseTabs />
          </div>
        </section>

        <section className="lp-section lp-dark" id="channel" aria-labelledby="channel-title">
          <div className="lp-wrap">
            <div className="lp-dark-grid">
              <div>
                <span className="lp-kicker">Telegram &amp; pairing</span>
                <h2 id="channel-title">
                  Orang asing tidak dilayani. <em>Itu disengaja.</em>
                </h2>
                <p className="lp-note">
                  Channel eksternal memakai default-deny. Pengirim yang belum diizinkan tidak
                  mendapat layanan agent, walaupun bot-nya bisa ditemukan.
                </p>
              </div>
              <div className="lp-pairing" aria-labelledby="pairing-title">
                <h3 id="pairing-title">Urutan pairing</h3>
                <ol>
                  <li>
                    <span className="lp-pair-num" aria-hidden="true">
                      1
                    </span>
                    <p>
                      Pengirim yang belum dikenal mengirim DM ke bot dan menerima kode sekali pakai.
                    </p>
                  </li>
                  <li>
                    <span className="lp-pair-num" aria-hidden="true">
                      2
                    </span>
                    <p>
                      Pemilik membuka panel Telegram di dashboard dan menyetujui kode itu dengan
                      Approve pairing.
                    </p>
                  </li>
                  <li>
                    <span className="lp-pair-num done" aria-hidden="true">
                      <Check size={14} />
                    </span>
                    <p>
                      Setelah disetujui, percakapan Telegram dan dashboard menjadi satu riwayat
                      untuk agent tersebut.
                    </p>
                  </li>
                </ol>
                <p className="lp-pairing-note">
                  <ShieldCheck size={15} aria-hidden="true" />
                  Allowlist tersedia untuk ID pengirim yang sudah dikenal, dan tetap wajib tertaut
                  ke akun.
                </p>
              </div>
            </div>
            <ul className="lp-rules">
              <li>
                <strong>Harus punya akun kataku.ai</strong>
                <p>Identitas Telegram tertaut ke akun, tidak ada pengirim anonim.</p>
              </li>
              <li>
                <strong>Pairing disetujui dari dashboard</strong>
                <p>Bukan dari bot, bukan dari terminal.</p>
              </li>
              <li>
                <strong>Izin bisa dicabut</strong>
                <p>Akses channel diatur per agent dan per pengguna dari panel pengaturan.</p>
              </li>
              <li>
                <strong>Data per organisasi terpisah</strong>
                <p>Agent, channel, dan memory berada di dalam satu organisasi.</p>
              </li>
            </ul>
          </div>
        </section>

        <section className="lp-section" id="ruang-kerja" aria-labelledby="ruang-kerja-title">
          <div className="lp-wrap lp-split">
            <div className="lp-split-head">
              <span className="lp-kicker">Ruang kerja tim</span>
              <h2 id="ruang-kerja-title">
                Ruang kerja milikmu, <em>atau milik timmu.</em>
              </h2>
              <p className="lp-note">
                Setiap akun dimulai dengan organisasinya sendiri. Pemilik bisa mengundang anggota
                lewat email, dan undangan berlaku satu hari.
              </p>
            </div>
            <dl className="lp-facts">
              <div>
                <dt>
                  <Users size={18} aria-hidden="true" />
                  Owner dan Member
                </dt>
                <dd>Hanya dua peran di tahap ini, supaya izin mudah dipahami.</dd>
              </div>
              <div>
                <dt>
                  <Lock size={18} aria-hidden="true" />
                  Agent tetap privat
                </dt>
                <dd>Agent milik pembuatnya, walaupun berada dalam organisasi yang sama.</dd>
              </div>
              <div>
                <dt>
                  <KeyRound size={18} aria-hidden="true" />
                  Provider model custom
                </dt>
                <dd>
                  Isi nama provider, ID model, URL, dan kunci API tanpa mengubah cara agent bekerja.
                </dd>
              </div>
              <div>
                <dt>
                  <Server size={18} aria-hidden="true" />
                  Self-host atau managed
                </dt>
                <dd>Dari codebase yang sama, sesuai rencana produk saat ini.</dd>
              </div>
            </dl>
          </div>
        </section>

        <section className="lp-cta" aria-labelledby="cta-title">
          <div className="lp-wrap">
            <div className="lp-cta-card">
              <h2 id="cta-title">
                Mulai dari satu agent yang <em>benar-benar kamu kenal.</em>
              </h2>
              <div className="lp-cta-side">
                <p>
                  Buat akun, beri agent itu nama dan identitas, pasang kunci API organisasimu, lalu
                  kirim pesan pertama dari dashboard.
                </p>
                <div className="lp-hero-cta">
                  <button type="button" className="lp-accent-btn lp-btn-lg" onClick={onRegister}>
                    Buat akun dan agent pertama
                  </button>
                  <button type="button" className="lp-btn-lg lp-ghost-inverse" onClick={onLogin}>
                    Masuk ke dashboard
                  </button>
                </div>
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className="lp-footer">
        <div className="lp-wrap lp-footer-in">
          <div className="lp-footer-brand">
            <Brand href="#top" />
            <p>Agent AI di dashboard dan Telegram. Proyek yang berdiri sendiri.</p>
          </div>
          <nav aria-label="Footer">
            {navItems.map((item) => (
              <a key={item.href} href={item.href}>
                {item.label}
              </a>
            ))}
            {docsLink}
          </nav>
        </div>
        <div className="lp-wrap lp-footer-bottom">
          <p>© 2026 kataku.ai</p>
          <p>Bahasa Indonesia</p>
        </div>
      </footer>
    </div>
  );
}
