import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronRight,
  Copy,
  ExternalLink,
  PanelLeft,
  Search,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import Brand from "./Brand";

type DocsProps = {
  onLogin: () => void;
  onRegister: () => void;
  onBack: () => void;
  loggedIn?: boolean;
};

type DocItem = { href: string; label: string; desc: string };

const docGroups: { title: string; items: DocItem[] }[] = [
  {
    title: "Mulai di sini",
    items: [
      {
        href: "#apa-itu",
        label: "Apa itu kataku.ai",
        desc: "agent, organisasi, provider custom, dan Telegram dalam satu ruang kerja",
      },
      {
        href: "#mulai-cepat",
        label: "Mulai cepat",
        desc: "lima langkah sampai pesan pertama terkirim",
      },
      {
        href: "#akun-organisasi",
        label: "Akun & organisasi",
        desc: "masuk, ruang kerja, anggota, dan undangan",
      },
      {
        href: "#agent-pertama",
        label: "Agent pertama",
        desc: "membuat dan mengatur identitas agent",
      },
    ],
  },
  {
    title: "Pakai setiap hari",
    items: [
      {
        href: "#byok",
        label: "Provider model custom",
        desc: "pakai endpoint dan kunci API milikmu sendiri",
      },
      {
        href: "#coding-agent",
        label: "Coding agent",
        desc: "membaca repository, mengubah kode, dan menjalankan verifikasi",
      },
      { href: "#chat", label: "Chat di dashboard", desc: "berbicara dengan agent dari dashboard" },
      {
        href: "#perintah",
        label: "Slash commands",
        desc: "perintah yang bekerja di dashboard dan Telegram",
      },
    ],
  },
  {
    title: "Kemampuan agent",
    items: [
      { href: "#skills", label: "Skills", desc: "instruksi tambahan per agent" },
      { href: "#memory", label: "Memory", desc: "catatan yang diingat agent" },
      { href: "#jadwal", label: "Tugas terjadwal", desc: "pengingat dan pesan proaktif" },
    ],
  },
  {
    title: "Channel & bantuan",
    items: [
      {
        href: "#telegram",
        label: "Telegram & pairing",
        desc: "menghubungkan bot Telegram ke agent",
      },
      {
        href: "#batas-fitur",
        label: "Batas fitur saat ini",
        desc: "yang belum tersedia di versi ini",
      },
      {
        href: "#kendala",
        label: "Kalau ada yang tidak bekerja",
        desc: "kendala spesifik dan cara memeriksanya",
      },
    ],
  },
] as const;

const docNav: DocItem[] = docGroups.flatMap((group) => group.items);

const quickLinks: DocItem[] = [
  {
    href: "#apa-itu",
    label: "Apa itu kataku.ai",
    desc: "agent, organisasi, provider custom, dan Telegram",
  },
  {
    href: "#mulai-cepat",
    label: "Mulai cepat",
    desc: "buat akun, buat agent, lalu kirim pesan pertama",
  },
  { href: "#perintah", label: "Slash commands", desc: "perintah di dashboard dan Telegram" },
  { href: "#coding-agent", label: "Coding agent", desc: "mulai bekerja di workspace terisolasi" },
  { href: "#telegram", label: "Telegram & pairing", desc: "hubungkan bot dan setujui pairing" },
] as const;

const commands = [
  { cmd: "/help", desc: "Menampilkan daftar perintah yang tersedia untuk agent ini." },
  {
    cmd: "/status",
    desc: "Menampilkan nama agent, model yang dipakai, dan sumber pesan (dashboard atau Telegram).",
  },
  {
    cmd: "/new",
    desc: "Mengarsipkan percakapan aktif dan memulai percakapan baru. Alias: /reset.",
  },
  { cmd: "/stop", desc: "Menghentikan pekerjaan agent yang sedang berjalan." },
  { cmd: "/retry", desc: "Mengirim ulang pesan pengguna terakhir ke agent." },
  { cmd: "/skills", desc: "Menampilkan daftar skill yang terpasang pada agent ini." },
  {
    cmd: "/whoami",
    desc: "Menampilkan konteks identitasmu: konteks pemilik di dashboard, atau peran channel di Telegram.",
  },
  {
    cmd: "/sethome",
    desc: "Menetapkan channel Telegram ini sebagai home channel untuk pesan terjadwal. Hanya bisa dari Telegram dan hanya untuk Owner channel.",
  },
  {
    cmd: "/<nama-skill>",
    desc: "Memanggil skill berdasarkan namanya, misalnya /caption-produk. Skill harus sudah ditambahkan di Pengaturan.",
  },
] as const;

function Eyebrow({ children }: { children: string }) {
  return (
    <p className="eyebrow">
      <span className="eyebrow-dot" aria-hidden="true" />
      {children}
    </p>
  );
}

export default function Docs({ onLogin, onRegister, onBack, loggedIn = false }: DocsProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeId, setActiveId] = useState("apa-itu");
  const [copied, setCopied] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const close = () => setMenuOpen(false);

  const q = query.trim().toLowerCase();
  const visibleGroups = docGroups
    .map((group) => ({
      ...group,
      items: q
        ? group.items.filter(
            (item) => item.label.toLowerCase().includes(q) || item.desc.toLowerCase().includes(q),
          )
        : group.items,
    }))
    .filter((group) => group.items.length > 0);
  const activeItem = docNav.find((item) => item.href === `#${activeId}`) ?? docNav[0];

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    const sections = docNav
      .map((item) => document.getElementById(item.href.slice(1)))
      .filter((el): el is HTMLElement => el !== null);
    let ticking = false;
    const update = () => {
      ticking = false;
      const line = 112;
      let current = sections[0]?.id ?? "apa-itu";
      for (const section of sections) {
        if (section.getBoundingClientRect().top <= line) current = section.id;
        else break;
      }
      if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2) {
        current = sections[sections.length - 1]?.id ?? current;
      }
      setActiveId(current);
    };
    const onScroll = () => {
      if (!ticking) {
        ticking = true;
        requestAnimationFrame(update);
      }
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, []);

  const markdown = [
    `# Dokumentasi kataku.ai`,
    ``,
    `Cara memakai kataku.ai, dari akun pertama sampai Telegram: agent, provider model custom, chat, skills, memory, tugas terjadwal, dan channel Telegram.`,
    ``,
    ...docGroups.flatMap((group) => [
      `## ${group.title}`,
      ...group.items.map((item) => `- ${item.label}: ${item.desc} (${item.href})`),
      ``,
    ]),
    `## Slash commands`,
    ...commands.map((c) => `- ${c.cmd}: ${c.desc}`),
  ].join("\n");

  const copyMarkdown = async () => {
    try {
      await navigator.clipboard.writeText(markdown);
    } catch {
      const area = document.createElement("textarea");
      area.value = markdown;
      document.body.appendChild(area);
      area.select();
      document.execCommand("copy");
      area.remove();
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="landing docs-page" id="top">
      <div className="docs-shell">
        <aside className="docs-sidebar" aria-label="Navigasi dokumentasi">
          <div className="docs-brand-row">
            <Brand href="#top" />
            <button
              type="button"
              className="ghost docs-collapse"
              onClick={() => searchRef.current?.focus()}
              aria-label="Fokus ke pencarian dokumen"
            >
              <PanelLeft size={16} aria-hidden="true" />
            </button>
          </div>

          <div className="docs-search">
            <Search size={14} aria-hidden="true" className="docs-search-icon" />
            <input
              ref={searchRef}
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Cari dokumen..."
              aria-label="Cari dokumen"
            />
            {query ? (
              <button
                type="button"
                className="docs-search-clear"
                onClick={() => {
                  setQuery("");
                  searchRef.current?.focus();
                }}
                aria-label="Hapus pencarian"
              >
                <X size={14} aria-hidden="true" />
              </button>
            ) : (
              <span className="docs-keys" aria-hidden="true">
                <kbd>Ctrl</kbd>
                <kbd>K</kbd>
              </span>
            )}
          </div>

          <nav className="docs-nav" aria-label="Daftar isi dokumentasi">
            {visibleGroups.length === 0 ? (
              <p className="docs-nav-empty" role="status">
                Tidak ada dokumen untuk &quot;{query}&quot;. Coba kata kunci lain, misalnya
                &quot;telegram&quot; atau &quot;skill&quot;.
              </p>
            ) : (
              visibleGroups.map((group) => (
                <div className="docs-nav-group" key={group.title}>
                  <p className="docs-nav-group-title">{group.title}</p>
                  <ul>
                    {group.items.map((item) => (
                      <li key={item.href}>
                        <a
                          href={item.href}
                          onClick={() => setActiveId(item.href.slice(1))}
                          className={activeId === item.href.slice(1) ? "is-active" : undefined}
                          aria-current={activeId === item.href.slice(1) ? "location" : undefined}
                        >
                          {item.label}
                        </a>
                      </li>
                    ))}
                  </ul>
                </div>
              ))
            )}
          </nav>

          <div className="docs-sidebar-foot">
            <button type="button" className="docs-foot-action" onClick={onBack}>
              <ArrowLeft size={14} aria-hidden="true" />
              {loggedIn ? "Kembali ke dashboard" : "Kembali ke beranda"}
            </button>
          </div>
        </aside>

        <div className="docs-main">
          <div className="docs-topbar">
            <button
              type="button"
              className="ghost docs-menu-btn"
              aria-expanded={menuOpen}
              aria-controls="docs-mobile-nav"
              onClick={() => setMenuOpen((v) => !v)}
            >
              <PanelLeft size={16} aria-hidden="true" />
              Menu
            </button>
            <p className="docs-crumb" aria-label="Posisi halaman">
              <BookOpen size={15} aria-hidden="true" className="docs-crumb-icon" />
              <span>Dokumentasi</span>
              <ChevronRight size={15} aria-hidden="true" className="docs-crumb-sep" />
              <span className="docs-crumb-current" aria-current="page">
                {activeItem.label}
              </span>
            </p>
            <div className="topbar-actions">
              {loggedIn ? (
                <button type="button" className="primary" onClick={onBack}>
                  Kembali ke dashboard
                </button>
              ) : (
                <>
                  <button type="button" className="ghost" onClick={onLogin}>
                    Masuk
                  </button>
                  <button type="button" className="primary" onClick={onRegister}>
                    Buat akun
                  </button>
                </>
              )}
            </div>
          </div>

          <div
            id="docs-mobile-nav"
            className={menuOpen ? "docs-mobile-nav open" : "docs-mobile-nav"}
          >
            <div className="docs-mobile-search">
              <Search size={14} aria-hidden="true" className="docs-search-icon" />
              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Cari dokumen..."
                aria-label="Cari dokumen"
              />
              {query ? (
                <button
                  type="button"
                  className="docs-search-clear"
                  onClick={() => setQuery("")}
                  aria-label="Hapus pencarian"
                >
                  <X size={14} aria-hidden="true" />
                </button>
              ) : null}
            </div>
            {visibleGroups.length === 0 ? (
              <p className="docs-nav-empty" role="status">
                Tidak ada dokumen untuk &quot;{query}&quot;. Coba kata kunci lain, misalnya
                &quot;telegram&quot; atau &quot;skill&quot;.
              </p>
            ) : (
              visibleGroups.map((group) => (
                <div className="docs-nav-group" key={group.title}>
                  <p className="docs-nav-group-title">{group.title}</p>
                  <ul>
                    {group.items.map((item) => (
                      <li key={item.href}>
                        <a
                          href={item.href}
                          onClick={() => {
                            setActiveId(item.href.slice(1));
                            close();
                          }}
                          className={activeId === item.href.slice(1) ? "is-active" : undefined}
                          aria-current={activeId === item.href.slice(1) ? "location" : undefined}
                        >
                          {item.label}
                        </a>
                      </li>
                    ))}
                  </ul>
                </div>
              ))
            )}
          </div>

          <main className="docs-content">
            <header className="docs-head">
              <p className="docs-kicker">Dokumentasi</p>
              <h1>
                Dokumentasi <em>kataku.ai</em>
              </h1>
              <p className="docs-lede">
                Cara memakai kataku.ai, dari akun pertama sampai Telegram. Halaman ini menjelaskan
                agent, provider model custom, chat, skills, memory, tugas terjadwal, dan channel
                Telegram yang tersedia di dashboard saat ini.
              </p>
              <div className="docs-actions">
                <button type="button" className="docs-action" onClick={copyMarkdown}>
                  {copied ? (
                    <Check size={14} aria-hidden="true" />
                  ) : (
                    <Copy size={14} aria-hidden="true" />
                  )}
                  {copied ? "Tersalin" : "Copy markdown"}
                </button>
                <a className="docs-action" href="#mulai-cepat">
                  Mulai cepat
                  <ArrowUpRight size={14} aria-hidden="true" />
                </a>
              </div>
              <p className="docs-copied" role="status" aria-live="polite">
                {copied ? "Ringkasan dokumentasi tersalin ke clipboard." : ""}
              </p>
              <div className="docs-rule" aria-hidden="true" />
              <ul className="docs-quicklinks" aria-label="Jalan pintas">
                {quickLinks.map((item) => (
                  <li key={item.href}>
                    <span className="docs-quick-bullet" aria-hidden="true" />
                    <a href={item.href}>{item.label}</a>
                    <span className="docs-quick-desc">{item.desc}</span>
                  </li>
                ))}
              </ul>
            </header>
            <section className="docs-section" id="apa-itu">
              <Eyebrow>01 · APA ITU</Eyebrow>
              <h2>Satu ruang kerja untuk beberapa agent AI milikmu.</h2>
              <p>
                kataku.ai adalah platform AI agent dengan dashboard chat dan channel Telegram. Kamu
                membuat agent dengan identitasnya sendiri, lalu berbicara dengannya dari dashboard
                atau dari Telegram. Keduanya membuka percakapan yang sama untuk agent yang sama,
                bukan dua riwayat terpisah.
              </p>
              <div className="docs-grid">
                <article className="docs-card">
                  <h3>Agent</h3>
                  <p>
                    Setiap agent punya nama, prompt sistem, model, skills, dan memory sendiri. Agent
                    bersifat privat milik pembuatnya, walaupun berada dalam organisasi yang sama.
                  </p>
                </article>
                <article className="docs-card">
                  <h3>Organisasi</h3>
                  <p>
                    Ruang kerja yang menaungi agent dan anggotanya. Setiap akun dimulai dengan
                    organisasinya sendiri, dan pemilik bisa mengundang anggota lewat email.
                  </p>
                </article>
                <article className="docs-card">
                  <h3>Provider custom</h3>
                  <p>
                    Setiap agent memakai endpoint model milikmu sendiri: nama provider, ID model,
                    URL, dan kunci API. Kunci tersimpan terenkripsi dan tidak dibagikan ke
                    organisasi lain.
                  </p>
                </article>
                <article className="docs-card">
                  <h3>Telegram</h3>
                  <p>
                    Satu bot Telegram untuk satu agent. Pengguna Telegram wajib punya akun kataku.ai
                    dan wajib disetujui dari dashboard sebelum bisa memakai agent.
                  </p>
                </article>
              </div>
            </section>

            <section className="docs-section" id="mulai-cepat">
              <Eyebrow>02 · MULAI CEPAT</Eyebrow>
              <h2>Lima langkah sampai pesan pertama terkirim.</h2>
              <div className="step-list">
                <div className="step-row">
                  <span className="step-num">01</span>
                  <div>
                    <h3>Buat akun</h3>
                    <p>
                      Klik <strong>Buat akun</strong>, isi nama, email, dan kata sandi. Organisasi
                      pertamamu dibuat bersama akun ini. Jika verifikasi email aktif, periksa email
                      kamu lalu masuk.
                    </p>
                  </div>
                </div>
                <div className="step-row">
                  <span className="step-num">02</span>
                  <div>
                    <h3>Buat agent</h3>
                    <p>
                      Di sidebar dashboard, tulis nama pada kolom <strong>Nama agent baru</strong>,
                      lalu klik <strong>Buat</strong>. Agent baru langsung terpilih.
                    </p>
                  </div>
                </div>
                <div className="step-row">
                  <span className="step-num">03</span>
                  <div>
                    <h3>Atur identitas agent</h3>
                    <p>
                      Di panel <strong>Pengaturan</strong>, bagian <strong>Identitas agent</strong>,
                      lengkapi nama dan prompt sistem, lalu klik <strong>Simpan</strong>.
                    </p>
                  </div>
                </div>
                <div className="step-row">
                  <span className="step-num">04</span>
                  <div>
                    <h3>Pasang provider model</h3>
                    <p>
                      Masih di Pengaturan, bagian <strong>Provider model custom</strong>, isi nama
                      provider, ID model, URL provider, dan kunci API, lalu klik{" "}
                      <strong>Simpan provider</strong>. Tanpa provider ini, agent hanya menjawab
                      slash command secara lokal.
                    </p>
                  </div>
                </div>
                <div className="step-row">
                  <span className="step-num">05</span>
                  <div>
                    <h3>Kirim pesan pertama</h3>
                    <p>
                      Kembali ke kolom chat, tulis pesan, lalu klik <strong>Kirim</strong>. Coba{" "}
                      <code>/help</code> untuk melihat perintah yang tersedia.
                    </p>
                  </div>
                </div>
              </div>
            </section>

            <section className="docs-section" id="akun-organisasi">
              <Eyebrow>03 · AKUN &amp; ORGANISASI</Eyebrow>
              <h2>Akun, organisasi, dan anggota.</h2>
              <h3>Masuk dan keluar</h3>
              <p>
                Gunakan tombol <strong>Masuk</strong> dengan email dan kata sandi akunmu. Tombol{" "}
                <strong>Keluar</strong> ada di bagian bawah sidebar dashboard. Lupa kata sandi bisa
                diproses dari halaman masuk lewat tombol <strong>Lupa kata sandi</strong>. Masuk
                dengan Google dan GitHub belum tersedia di versi ini.
              </p>
              <h3>Memilih dan membuat organisasi</h3>
              <p>
                Organisasi aktif dipilih dari menu <strong>Ruang kerja aktif</strong> di sidebar.
                Untuk membuat organisasi baru, tulis namanya pada kolom{" "}
                <strong>Nama organisasi baru</strong>, lalu klik <strong>Buat</strong>. Agent,
                channel, dan memory selalu berada di dalam satu organisasi.
              </p>
              <h3>Anggota dan undangan</h3>
              <p>
                Daftar anggota tampil di Pengaturan pada bagian <strong>Anggota organisasi</strong>,
                lengkap dengan perannya. Hanya <strong>owner</strong> yang bisa mengundang anggota.
                Undangan dikirim lewat email dan berlaku 1 hari. Penerima membuka tautan undangan,
                lalu klik <strong>Terima undangan</strong>. Ada dua peran saat ini: owner dan
                member.
              </p>
            </section>

            <section className="docs-section" id="agent-pertama">
              <Eyebrow>04 · AGENT</Eyebrow>
              <h2>Membuat dan mengatur agent.</h2>
              <p>
                Agent dibuat dari sidebar dan diatur dari panel Pengaturan. Setiap perubahan
                identitas hanya berlaku untuk agent tersebut.
              </p>
              <ul className="docs-list">
                <li>
                  <strong>Nama:</strong> nama tampilan agent di sidebar dan header chat.
                </li>
                <li>
                  <strong>Prompt sistem:</strong> instruksi dasar yang menentukan cara agent
                  menjawab, nada, dan batas pekerjaannya.
                </li>
                <li>
                  <strong>Provider model:</strong> diatur terpisah di bagian{" "}
                  <strong>Provider model custom</strong>: nama provider, ID model, URL, dan kunci
                  API.
                </li>
                <li>
                  <strong>Simpan:</strong> menyimpan nama dan prompt sistem.
                </li>
                <li>
                  <strong>Hapus:</strong> menghapus agent setelah konfirmasi. Tindakan ini tidak
                  bisa dibatalkan dari dashboard.
                </li>
              </ul>
              <p>
                Agent lain di organisasi yang sama tidak otomatis bisa memakai agent milikmu. Daftar{" "}
                <strong>Percakapan terakhir</strong> di sidebar menampilkan sampai 8 percakapan
                terakhir untuk agent yang sedang dipilih. Klik salah satu untuk membuka riwayatnya.
              </p>
            </section>

            <section className="docs-section" id="byok">
              <Eyebrow>06 · PROVIDER MODEL</Eyebrow>
              <h2>Provider custom: pakai endpoint model milikmu.</h2>
              <p>
                kataku.ai tidak menyediakan kuota model bersama. Setiap agent memakai provider yang
                kamu pasang sendiri: nama provider, ID model, URL dasar endpoint yang kompatibel
                dengan format chat OpenAI, dan kunci API. Biaya model ditagihkan ke akun provider
                pemilik kunci.
              </p>
              <ol className="docs-steps">
                <li>Pilih agent di sidebar.</li>
                <li>
                  Buka panel <strong>Pengaturan</strong>, bagian{" "}
                  <strong>Provider model custom</strong>.
                </li>
                <li>Isi nama provider, misalnya nama layanan atau gateway yang kamu pakai.</li>
                <li>Isi ID model persis seperti yang dikenal endpoint tersebut.</li>
                <li>
                  Isi URL provider, misalnya <code>https://api.contoh.com/v1</code>, dan tempel
                  kunci API pada kolom yang tersedia.
                </li>
                <li>
                  Klik <strong>Simpan provider</strong>. Kunci tersimpan terenkripsi dengan cakupan
                  organisasi.
                </li>
              </ol>
              <p>
                Jika provider belum dipasang, agent membalas bahwa kunci API provider belum dipasang
                dan mengarahkanmu ke panel ini. Slash command seperti <code>/help</code>,{" "}
                <code>/status</code>, <code>/skills</code>, dan <code>/whoami</code> tetap bisa
                menjawab tanpa provider model.
              </p>
            </section>

            <section className="docs-section" id="coding-agent">
              <Eyebrow>06 · CODING AGENT</Eyebrow>
              <h2>Mulai coding dari percakapan agent.</h2>
              <p>
                Coding agent membantu membaca repository, mengubah file, dan menjalankan verifikasi
                di ruang kerja yang terisolasi. Kamu tetap melihat status pekerjaan dan menyetujui
                operasi yang berisiko dari dashboard.
              </p>
              <h3>Mengaktifkan coding agent</h3>
              <ol className="docs-steps">
                <li>Pilih agent dari sidebar dashboard.</li>
                <li>
                  Buka <strong>Pengaturan</strong>, lalu cari bagian <strong>Agent coding</strong>.
                </li>
                <li>
                  Aktifkan toggle <strong>Coding agent aktif</strong>.
                </li>
                <li>
                  Pastikan provider model dan kunci API sudah tersimpan pada bagian{" "}
                  <strong>Provider model custom</strong>.
                </li>
              </ol>
              <h3>Memulai pekerjaan pertama</h3>
              <p>
                Kembali ke chat dan jelaskan pekerjaan yang ingin dilakukan. Sebutkan repository,
                file, atau perintah verifikasi bila sudah tahu.
              </p>
              <div className="code-block">
                <code>
                  Periksa struktur repository ini, jelaskan file yang perlu diubah, lalu tunggu
                  persetujuanku sebelum membuat patch.
                </code>
              </div>
              <p>Contoh permintaan lain:</p>
              <ul className="docs-list">
                <li>
                  <code>Jalankan bun test dan jelaskan test yang gagal.</code>
                </li>
                <li>
                  <code>Perbaiki error typecheck, lalu tampilkan diff perubahan.</code>
                </li>
                <li>
                  <code>Baca README dan jelaskan cara menjalankan project ini.</code>
                </li>
              </ul>
              <h3>Memahami status dan persetujuan</h3>
              <ul className="docs-list">
                <li>
                  <strong>Workspace dibuat:</strong> ruang kerja terisolasi sudah tersedia untuk
                  percakapan ini.
                </li>
                <li>
                  <strong>Tool selesai:</strong> operasi seperti membaca file, mencari teks, atau
                  menjalankan test sudah selesai.
                </li>
                <li>
                  <strong>Menunggu persetujuan:</strong> agent belum menjalankan operasi tersebut.
                  Periksa detailnya, lalu klik <strong>Setujui dan jalankan</strong> atau{" "}
                  <strong>Tolak</strong>.
                </li>
                <li>
                  <strong>Diff:</strong> ringkasan perubahan yang dapat kamu review sebelum
                  pekerjaan dianggap selesai.
                </li>
              </ul>
              <h3>Operasi yang biasanya meminta persetujuan</h3>
              <p>
                Membuat atau mengubah file, menghapus file, memasang dependency, menjalankan script
                yang tidak dikenal, commit, dan push Git dapat meminta persetujuan. Command aman
                seperti <code>bun test</code>, <code>bun run typecheck</code>,{" "}
                <code>bun run lint</code>, <code>bun run build</code>, <code>git status</code>, dan{" "}
                <code>git diff</code> dapat berjalan otomatis.
              </p>
              <h3>Alur yang disarankan</h3>
              <ol className="docs-steps">
                <li>Minta agent membaca dan menjelaskan repository terlebih dahulu.</li>
                <li>Minta rencana perubahan sebelum patch dibuat.</li>
                <li>Review detail persetujuan sebelum menyetujuinya.</li>
                <li>Minta agent menjalankan test atau typecheck setelah patch diterapkan.</li>
                <li>Periksa diff akhir sebelum menyalin perubahan ke repository utama.</li>
              </ol>
              <p>
                Jika coding agent tidak muncul, periksa toggle-nya, provider model, dan kunci API
                agent.
              </p>
            </section>

            <section className="docs-section" id="chat">
              <Eyebrow>07 · CHAT</Eyebrow>
              <h2>Berbicara dengan agent di dashboard.</h2>
              <p>
                Pilih agent di sidebar, tulis pesan pada kolom{" "}
                <strong>Tulis pesan untuk agent ini</strong>, lalu klik <strong>Kirim</strong> atau
                tekan Enter pada formulir chat. Saat agent bekerja, indikator mengetik tampil di
                area pesan.
              </p>
              <ul className="docs-list">
                <li>
                  <strong>Ulangi:</strong> mengirim ulang pesan pengguna terakhir, sama seperti{" "}
                  <code>/retry</code>.
                </li>
                <li>
                  <strong>Stop:</strong> menghentikan pekerjaan agent yang sedang berjalan, sama
                  seperti <code>/stop</code>.
                </li>
                <li>
                  <strong>Chip tool:</strong> setelah balasan selesai, chip di bawah nama agent
                  menampilkan tool yang sudah selesai dijalankan beserta statusnya, misalnya memory
                  disimpan · selesai.
                </li>
                <li>
                  <strong>Percakapan terakhir:</strong> klik item di sidebar untuk membuka kembali
                  riwayat percakapan agent tersebut.
                </li>
              </ul>
              <p>
                Secara default agent dapat memakai enam tool bawaan saat menjawab: menyimpan fakta
                penting ke memory agent, membuat tugas terjadwal, mencari informasi terbaru di web
                publik, membuka dan membaca halaman web publik, mengusulkan satu perintah shell
                read-only, serta tool pemanggilan program yang saat ini masih menolak eksekusi kode
                sampai sandbox tersedia. Hasil tool tampil sebagai chip di bawah nama agent, dengan
                status selesai setelah balasan terkirim.
              </p>
              <p>
                Perintah shell tidak pernah langsung berjalan. Agent hanya mengusulkan satu perintah
                read-only di folder kerja server, misalnya <code>dir</code> atau{" "}
                <code>git status</code>. Kamu yang memutuskan lewat kartu persetujuan di percakapan:
                Setujui dan jalankan, atau Tolak. Persetujuan berlaku 10 menit. Redirect, rantai
                perintah, penulisan dan penghapusan file, instalasi, dan akses jaringan selalu
                ditolak. Hasil perintah tampil sebagai pesan di percakapan yang sama. Dari Telegram,
                persetujuan tetap dilakukan di dashboard.
              </p>
            </section>

            <section className="docs-section" id="perintah">
              <Eyebrow>08 · SLASH COMMANDS</Eyebrow>
              <h2>Perintah yang bekerja di dashboard dan Telegram.</h2>
              <p>
                Ketik perintah ini langsung di kolom chat dashboard atau di DM bot Telegram.
                Perintah yang sama bekerja di kedua tempat, kecuali <code>/sethome</code> yang hanya
                untuk Telegram.
              </p>
              <div className="docs-table-wrap">
                <table className="docs-table">
                  <thead>
                    <tr>
                      <th scope="col">Perintah</th>
                      <th scope="col">Fungsi</th>
                    </tr>
                  </thead>
                  <tbody>
                    {commands.map((row) => (
                      <tr key={row.cmd}>
                        <th scope="row">
                          <code>{row.cmd}</code>
                        </th>
                        <td>{row.desc}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            <section className="docs-section" id="skills">
              <Eyebrow>09 · SKILLS</Eyebrow>
              <h2>Skills: instruksi tambahan per agent.</h2>
              <p>
                Skill adalah instruksi tambahan yang menempel pada satu agent. Skill dipakai untuk
                pekerjaan berulang, misalnya format caption produk atau langkah ringkasan laporan,
                tanpa menulis ulang instruksi yang sama di setiap pesan.
              </p>
              <h3>Menambah skill</h3>
              <ol className="docs-steps">
                <li>Pilih agent di sidebar.</li>
                <li>
                  Di Pengaturan, bagian <strong>Skills</strong>, isi <strong>Nama skill</strong> dan{" "}
                  <strong>Instruksi</strong>.
                </li>
                <li>
                  Klik <strong>Tambah skill</strong>. Skill tampil pada daftar di atas formulir.
                </li>
              </ol>
              <h3>Memanggil skill</h3>
              <p>
                Ketik <code>/skills</code> untuk melihat skill yang terpasang. Panggil skill dengan
                menulis <code>/</code> diikuti nama skillnya di awal pesan, atau gunakan{" "}
                <code>/skill nama-skill</code> bila pesan juga memiliki argumen. Contoh:{" "}
                <code>/skill caption-produk buat tiga pilihan caption untuk peluncuran besok</code>.
                Instruksi skill diterapkan pada pesan tersebut. Skill satu agent tidak berlaku untuk
                agent lain.
              </p>
              <h3>Delegasi ke agent spesialis</h3>
              <p>
                Agent dapat meminta bantuan satu agent lain dalam organisasi yang sama untuk satu
                tugas terarah. Beri nama agent spesialis dan tugasnya, misalnya{" "}
                <code>delegasikan riset kompetitor ke agent Researcher</code>. Agent spesialis
                mengembalikan hasil ke agent utama dan tidak dapat mendelegasikan lagi.
              </p>
            </section>

            <section className="docs-section" id="memory">
              <Eyebrow>10 · MEMORY</Eyebrow>
              <h2>Memory: catatan yang diingat agent.</h2>
              <p>
                Memory menyimpan catatan untuk satu agent dan satu pengguna. Catatan ini dibaca
                agent pada percakapan berikutnya, misalnya nada brand, preferensi format, atau fakta
                yang harus selalu diingat.
              </p>
              <h3>Menambah memory secara manual</h3>
              <ol className="docs-steps">
                <li>Pilih agent di sidebar.</li>
                <li>
                  Di Pengaturan, bagian <strong>Memory</strong>, tulis catatan pada kolom{" "}
                  <strong>Tambah memory</strong>.
                </li>
                <li>
                  Klik <strong>Simpan memory</strong>. Catatan tampil pada daftar memory agent.
                </li>
              </ol>
              <p>
                Agent juga bisa menyimpan memory sendiri lewat tool bawaan saat kamu memintanya
                mengingat sesuatu di chat. Memory agent satu tidak tercampur dengan memory agent
                lain.
              </p>
              <h3>Menghubungkan memory ke aplikasi lain (API dan MCP)</h3>
              <p>
                Memory agent bisa dibaca, dicari, ditambah, dan dihapus dari aplikasi lain lewat
                REST API atau MCP (Model Context Protocol). Akses memakai API key per agent, dibuat
                di Pengaturan, bagian <strong>Koneksi eksternal (API dan MCP)</strong>.
              </p>
              <ol className="docs-steps">
                <li>Pilih agent di sidebar, buka Pengaturan, lalu ke bagian Koneksi eksternal.</li>
                <li>
                  Isi <strong>Nama key</strong> (misalnya nama aplikasi), centang akses yang
                  dibutuhkan, lalu klik <strong>Buat API key</strong>.
                </li>
                <li>
                  Simpan key yang tampil. Key hanya tampil sekali; jika hilang, cabut key lama dan
                  buat key baru.
                </li>
              </ol>
              <p>
                REST API: kirim header <code>Authorization: Bearer &lt;API_KEY&gt;</code> ke{" "}
                <code>GET /api/v1/memory</code> (pakai <code>?q=kata</code> untuk mencari dan{" "}
                <code>?limit=50</code> untuk membatasi), <code>POST /api/v1/memory</code> dengan isi{" "}
                <code>{'{ "content": "..." }'}</code>, <code>GET /api/v1/memory/:id</code>, dan{" "}
                <code>DELETE /api/v1/memory/:id</code>. MCP: klien yang mendukung server jarak jauh
                memakai URL <code>POST /mcp</code> dengan header yang sama; klien lokal seperti
                Claude Desktop memakai package <code>apps/mcp-server</code> lewat stdio. Panel
                Koneksi eksternal berisi contoh persis untuk ketiganya dan tombol salinnya.
              </p>
              <p>
                Key dibatasi scope: <code>memory:read</code> untuk membaca dan mencari,{" "}
                <code>memory:write</code> untuk menambah, <code>memory:delete</code> untuk
                menghapus. Key satu agent tidak bisa membaca memory agent lain. Klik{" "}
                <strong>Cabut key</strong> kapan saja untuk mematikan aksesnya tanpa mengubah
                password akun.
              </p>
            </section>

            <section className="docs-section" id="jadwal">
              <Eyebrow>11 · TUGAS TERJADWAL</Eyebrow>
              <h2>Pengingat dan pesan proaktif.</h2>
              <p>
                Tugas terjadwal membuat agent mengirim pesan pada waktu yang kamu tentukan ke home
                channel Telegram. Tugas dibuat dari Pengaturan atau diminta langsung lewat chat.
              </p>
              <h3>Membuat tugas dari Pengaturan</h3>
              <ol className="docs-steps">
                <li>Pilih agent di sidebar.</li>
                <li>
                  Di Pengaturan, bagian <strong>Tugas terjadwal</strong>, isi{" "}
                  <strong>Jalankan pada (datetime ISO)</strong>, misalnya{" "}
                  <code>2026-10-28T09:00:00+07:00</code>.
                </li>
                <li>
                  Isi <strong>Prompt</strong> dengan isi pesan yang harus dikirim.
                </li>
                <li>
                  Klik <strong>Jadwalkan</strong>. Tugas tampil dengan jadwal dan waktu berikutnya.
                </li>
              </ol>
              <p>
                Tugas berjalan satu kali pada jadwalnya. Agar pesan terkirim, agent harus punya home
                channel Telegram dan akun Telegram kamu harus sudah tertaut dan disetujui. Tetapkan
                home channel dengan mengirim <code>/sethome</code> ke bot dari Telegram, atau klik{" "}
                <strong>Jadikan home</strong> pada channel di Pengaturan. Kamu juga bisa meminta
                agent membuat pengingat lewat chat, misalnya meminta pengingat pada jam tertentu.
              </p>
            </section>

            <section className="docs-section" id="telegram">
              <Eyebrow>12 · TELEGRAM &amp; PAIRING</Eyebrow>
              <h2>Menghubungkan bot Telegram ke agent.</h2>
              <p>
                Satu bot Telegram melayani satu agent. Webhook membutuhkan <code>PUBLIC_URL</code>{" "}
                yang bisa diakses publik. Jika alamat dashboard hanya berjalan lokal, bot belum bisa
                menerima pesan.
              </p>
              <h3>Menghubungkan bot</h3>
              <ol className="docs-steps">
                <li>
                  Buat bot lewat{" "}
                  <a href="https://t.me/BotFather" target="_blank" rel="noreferrer">
                    @BotFather <ExternalLink size={13} aria-hidden="true" />
                  </a>{" "}
                  di Telegram dan salin token botnya.
                </li>
                <li>
                  Pilih agent di dashboard, buka Pengaturan, bagian{" "}
                  <strong>Telegram channel</strong>.
                </li>
                <li>
                  Tempel token pada kolom <strong>Token bot</strong>.
                </li>
                <li>
                  Klik <strong>Hubungkan Telegram</strong>. Jika berhasil, nama pengguna bot tampil
                  pada pesan status.
                </li>
              </ol>
              <h3>Menautkan akun Telegram kamu</h3>
              <ol className="docs-steps">
                <li>Kirim pesan apa pun ke bot. Bot membalas dengan ID numerik Telegram kamu.</li>
                <li>
                  Di Pengaturan, bagian <strong>Pengguna channel (wajib punya akun)</strong>, isi ID
                  tersebut pada kolom <strong>ID numerik Telegram kamu</strong>.
                </li>
                <li>
                  Klik <strong>Tautkan akun saya</strong>. Status awal pairing adalah menunggu
                  persetujuan.
                </li>
                <li>
                  Pemilik agent klik <strong>Approve pairing</strong> pada pengguna tersebut di
                  daftar Pengguna channel.
                </li>
              </ol>
              <p>
                Pengirim yang belum tertaut menerima petunjuk untuk mendaftar dan menautkan akun.
                Pengirim yang masih menunggu persetujuan menerima pemberitahuan bahwa pairing belum
                disetujui. Akses yang dicabut lewat tombol <strong>Cabut izin</strong> membuat bot
                menolak layanan untuk pengguna tersebut. Setelah disetujui, percakapan Telegram dan
                dashboard menjadi satu riwayat untuk agent yang sama.
              </p>
              <h3>Home channel</h3>
              <p>
                Home channel adalah channel tujuan pesan terjadwal. Tetapkan dari daftar channel di
                Pengaturan dengan tombol <strong>Jadikan home</strong>, atau kirim{" "}
                <code>/sethome</code> ke bot dari Telegram sebagai Owner channel.
              </p>
            </section>

            <section className="docs-section" id="batas-fitur">
              <Eyebrow>13 · BATAS FITUR SAAT INI</Eyebrow>
              <h2>Yang belum tersedia di versi ini.</h2>
              <ul className="docs-list">
                <li>Masuk dengan Google dan GitHub belum tersedia.</li>
                <li>
                  Provider model adalah provider custom milikmu sendiri dengan endpoint yang
                  kompatibel dengan format chat OpenAI; tidak ada provider bawaan.
                </li>
                <li>
                  Tanpa provider custom terpasang, agent hanya menjawab slash command secara lokal
                  dan belum bisa menjawab chat model.
                </li>
                <li>
                  Telegram membutuhkan token bot asli dan <code>PUBLIC_URL</code> publik agar
                  webhook terpasang.
                </li>
                <li>
                  Generate media belum tersedia. Tools agent yang berjalan saat ini adalah menyimpan
                  memory, membuat tugas terjadwal, pencarian web publik, membuka halaman web publik,
                  dan perintah shell read-only yang selalu menunggu persetujuan kamu dulu.
                  Pemanggilan program belum menjalankan kode karena sandbox belum tersedia.
                </li>
                <li>
                  Tugas terjadwal berjalan satu kali pada jadwalnya, bukan berulang. Buat tugas baru
                  untuk jadwal berikutnya.
                </li>
                <li>
                  Pengaturan tampil sebagai modal pop-up dari menu Atur agent di sidebar (di ponsel
                  dari tab Pengaturan). Tutup dengan tombol Tutup, tombol Escape, atau klik di luar
                  modal.
                </li>
              </ul>
              <div className="docs-cta">
                <div>
                  <h3>Siap membuat agent pertama?</h3>
                  <p>
                    Buat akun, pasang kunci API organisasimu, lalu kirim pesan pertama dari
                    dashboard.
                  </p>
                </div>
                <button
                  type="button"
                  className="cta-button"
                  onClick={loggedIn ? onBack : onRegister}
                >
                  {loggedIn ? "Kembali ke dashboard" : "Buat akun dan agent pertama"}
                  <ArrowRight size={16} aria-hidden="true" />
                </button>
              </div>
            </section>

            <section className="docs-section" id="kendala">
              <Eyebrow>14 · KENDALA SPESIFIK</Eyebrow>
              <h2>Kalau ada yang tidak bekerja.</h2>
              <h3>Agent menjawab kunci API provider belum dipasang</h3>
              <p>
                Pasang provider model di Pengaturan, bagian <strong>Provider model custom</strong>,
                lalu kirim pesan lagi. Slash command tetap bisa dipakai sebelum provider terpasang.
              </p>
              <h3>Bot Telegram belum membalas</h3>
              <p>
                Pastikan token bot benar dan <code>PUBLIC_URL</code> bisa diakses publik. Webhook
                tidak terpasang bila dashboard hanya berjalan di alamat lokal.
              </p>
              <h3>Bot membalas pairing belum disetujui</h3>
              <p>
                Tautkan ID numerik Telegram kamu di Pengaturan, lalu minta pemilik agent menekan{" "}
                <strong>Approve pairing</strong> pada daftar Pengguna channel.
              </p>
              <h3>Bot membalas akses dicabut</h3>
              <p>
                Pengguna channel kamu berstatus revoked. Minta pemilik agent mengembalikan izin dari
                daftar Pengguna channel sebelum memakai bot lagi.
              </p>
              <h3>Pesan terjadwal tidak datang</h3>
              <p>
                Tugas terjadwal hanya terkirim bila agent punya home channel dan akun Telegram kamu
                sudah tertaut serta berstatus disetujui. Tetapkan home dengan <code>/sethome</code>{" "}
                dari Telegram atau tombol <strong>Jadikan home</strong> di Pengaturan.
              </p>
              <h3>Email verifikasi atau undangan tidak sampai</h3>
              <p>
                Verifikasi email, lupa kata sandi, dan undangan anggota memerlukan SMTP yang aktif
                di server. Tanpa SMTP, tautan email tidak terkirim.
              </p>
            </section>

            <a className="docs-next" href="#mulai-cepat">
              <span className="docs-next-label">
                Mulai cepat
                <ArrowRight size={15} aria-hidden="true" />
              </span>
              <span className="docs-next-desc">
                Buat akun, buat agent, pasang kunci model, lalu kirim pesan pertama.
              </span>
            </a>
          </main>
        </div>
      </div>
    </div>
  );
}
