# Guideline: Membangun Project dengan Daytona

> **Tanggal:** 2026-10-30
> **Sumber:** `daytona-llms-full.txt` (dokumentasi resmi Daytona, di-generate 2026-10-29)
> **Bahasa contoh:** Python (utama), padanan TypeScript ada di [Lampiran A](#lampiran-a-padanan-python--typescript)

## TL;DR

1. Simpan `DAYTONA_API_KEY` di `.env` dan jangan pernah di-commit.
2. Siapkan environment **sekali saja** sebagai **snapshot** (Declarative Builder), lalu buat sandbox dari snapshot itu. Jangan install dependency setiap kali sandbox dibuat.
3. Gunakan **satu sandbox per tugas/user** dan **selalu pasang kebijakan lifecycle** (`auto_stop_interval`, `ephemeral`, `ttl_minutes`) supaya tidak ada sandbox yatim yang terus ditagih.
4. Jangan menaruh kredensial di `env_vars`. Pakai **Secrets** dengan host allowlist, dan batasi jaringan dengan **firewall**.
5. Tangani error dengan class `DaytonaError` yang spesifik, dan lakukan retry dengan backoff khusus untuk `429`/`5xx`.
6. Kalau perlu banyak sandbox sekaligus, pakai `AsyncDaytona` + `asyncio.gather` dari satu snapshot (pola *snapshot fan-out*).

---

## 1. Apa itu Daytona dan kapan dipakai

Daytona adalah infrastruktur untuk **menjalankan kode yang dibuat AI (atau kode tak tepercaya) secara aman**. Unit utamanya adalah **sandbox**: komputer terisolasi yang punya kernel, filesystem, network stack, serta vCPU/RAM/disk sendiri. Sandbox container biasa siap dalam waktu kurang dari 90 ms.

Cocok untuk:
- **AI coding agent**: agent menulis lalu menjalankan kode, clone repo, menjalankan test.
- **Code interpreter / analisis data**: menjalankan Python dari LLM dan mengambil chart atau hasilnya.
- **Preview aplikasi**: menjalankan web app di sandbox dan membagikan URL preview.
- **Evaluasi dan RL training**: ratusan sandbox paralel dengan environment identik.
- **Computer use**: desktop Linux/Windows/macOS yang dikendalikan agent.

### Jenis sandbox

| Kelas | Kegunaan | Fitur khusus |
|---|---|---|
| **Container** (default) | Eksekusi kode umum | Paling cepat, mendukung Dockerfile/declarative image, bisa di-archive |
| **Linux VM** | Tool khusus Linux, butuh kernel penuh | Pause/resume, fork, snapshot memori |
| **Windows** | Aplikasi Windows | Pause/resume, fork |
| **macOS** | Otomasi aplikasi dan desktop | Computer Use, VNC, SSH |
| **GPU** | CUDA, serving LLM (vLLM/SGLang), training | H100/H200/B200/B300, RTX, MI355X. Otomatis dihapus saat di-stop |

Snapshot default yang siap pakai:

| Snapshot | vCPU | RAM | Disk | Kelas |
|---|---|---|---|---|
| `daytona-small` | 1 | 1 GiB | 3 GiB | Container |
| `daytona-medium` | 2 | 4 GiB | 8 GiB | Container |
| `daytona-large` | 4 | 8 GiB | 10 GiB | Container |
| `daytona-vm-small/medium/large` | 1/2/4 | 1/4/8 GiB | 3/8/10 GiB | Linux VM |
| `windows-small/medium/large` | 1/2/4 | 4/8/16 GiB | 30/50/50 GiB | Windows |
| `daytona-gpu` | 1 | 1 GiB | 1 GiB (+1 GPU) | GPU |

---

## 2. Persiapan

### 2.1 Akun dan API key
1. Daftar di [app.daytona.io](https://app.daytona.io).
2. Buat API key di [app.daytona.io/dashboard/keys](https://app.daytona.io/dashboard/keys). Berikan hanya *scope* yang dibutuhkan.
3. Verifikasi email supaya mendapat **Tier 1**. Untuk kuota lebih besar, lihat [§9](#9-kuota-rate-limit-dan-biaya).

### 2.2 Install SDK

| Bahasa | Perintah |
|---|---|
| Python | `pip install daytona` |
| TypeScript | `npm install @daytona/sdk` |
| Ruby | `gem install daytona` |
| Go | `go get github.com/daytona/clients/sdk-go` (Go 1.25+) |
| Java | dependency `io.daytona:sdk-java` (Java 11+) |
| CLI | lihat docs CLI (`daytona create`, `daytona exec`, `daytona ssh`, …) |

### 2.3 Environment variable

Urutan prioritas konfigurasi SDK: **kode → env proses → `.env.local`/`.env` → default**.

| Variabel | Fungsi |
|---|---|
| `DAYTONA_API_KEY` | Wajib (kecuali memakai JWT) |
| `DAYTONA_API_URL` | Default `https://app.daytona.io/api`. **Hanya dibaca dari kode/env proses, bukan dari `.env`** |
| `DAYTONA_TARGET` | Region default, misalnya `us` |
| `DAYTONA_JWT_TOKEN` + `DAYTONA_ORGANIZATION_ID` | Alternatif dari `daytona login` |

```bash
# .env  (tambahkan ke .gitignore!)
DAYTONA_API_KEY=YOUR_API_KEY
DAYTONA_TARGET=us
```

---

## 3. Struktur project yang disarankan

```
my-daytona-app/
├── .env                    # DAYTONA_API_KEY (jangan di-commit)
├── .gitignore
├── requirements.txt        # daytona, dll.
├── sandbox_env/
│   ├── requirements.txt    # dependency yang di-install DI DALAM sandbox
│   └── build_snapshot.py   # build snapshot sekali (Langkah 1)
├── app/
│   ├── client.py           # inisialisasi Daytona client (singleton)
│   ├── sandbox_runner.py   # create → run → cleanup (Langkah 2–4)
│   ├── errors.py           # retry/backoff (Langkah 6)
│   └── main.py
└── tests/
```

Prinsipnya:
- **Pisahkan dependency host dan dependency sandbox.** `requirements.txt` di root untuk aplikasi kamu, sedangkan `sandbox_env/requirements.txt` untuk isi snapshot.
- **Build snapshot adalah langkah deploy, bukan langkah runtime.** Jalankan `build_snapshot.py` di CI atau saat ada perubahan dependency.
- **Bungkus semua akses Daytona** di satu modul (`sandbox_runner.py`) supaya cleanup dan error handling konsisten.

---

## 4. Langkah demi langkah

### Langkah 0: Hello World (cek setup)

```python
from daytona import Daytona

daytona = Daytona()                     # membaca DAYTONA_API_KEY dari env/.env
sandbox = daytona.create()
try:
    res = sandbox.process.code_run('print("Hello World")')
    print(res.result)
finally:
    sandbox.delete()
```

Jalankan ini sekali untuk memastikan API key dan jaringan berfungsi.

### Langkah 1: Definisikan environment sebagai snapshot

Daripada menjalankan `pip install` di setiap sandbox, **build image sekali** lalu daftarkan sebagai snapshot.

```python
# sandbox_env/build_snapshot.py
from daytona import Daytona, Image, CreateSnapshotParams

daytona = Daytona()

image = (
    Image.debian_slim("3.12")
    .pip_install_from_requirements("sandbox_env/requirements.txt")
    .run_commands("apt-get update && apt-get install -y git curl && rm -rf /var/lib/apt/lists/*")
    .env({"PYTHONUNBUFFERED": "1"})
    .workdir("/home/daytona")
)

daytona.snapshot.create(
    CreateSnapshotParams(name="myapp-env-v1", image=image),
    on_logs=print,   # stream log build
)
```

Aturan penting:
- Image dari registry **wajib memakai tag atau digest yang spesifik**. Tag `latest`, `lts`, dan `stable` **tidak didukung**.
- Beri **versi pada nama snapshot** (`myapp-env-v1`, `-v2`, …) supaya rollback mudah.
- Gabungkan `apt-get update && install && cleanup` dalam **satu** `run_commands` agar layer lebih sedikit.
- Kalau memakai user non-root: lakukan instalasi sebagai root dulu, baru buat user dan pindah dengan `USER`.
- Declarative image/Dockerfile **hanya untuk sandbox container dan GPU**. Untuk VM, push image ke registry atau buat snapshot dari sandbox.
- Untuk eksperimen cepat, image bisa langsung dipakai tanpa snapshot (`CreateSandboxFromImageParams(image=image)`). Hasil build-nya di-cache selama 24 jam.

### Langkah 2: Buat sandbox dengan kebijakan yang jelas

```python
# app/sandbox_runner.py
from daytona import Daytona, CreateSandboxFromSnapshotParams

daytona = Daytona()

def create_task_sandbox(task_id: str, user_id: str):
    return daytona.create(CreateSandboxFromSnapshotParams(
        snapshot="myapp-env-v1",
        language="python",
        env_vars={"LOG_LEVEL": "info"},          # HANYA nilai non-rahasia
        secrets={"OPENAI_API_KEY": "openai-key"},  # rahasia lewat Secrets (lihat §6)
        labels={"app": "myapp", "task": task_id, "user": user_id},
        auto_stop_interval=15,     # menit idle sebelum di-stop (default 15, 0 = tidak pernah)
        auto_delete_interval=60,   # hapus setelah 60 menit dalam kondisi stopped
        ttl_minutes=120,           # batas keras: dihancurkan 2 jam setelah dibuat
    ))
```

Untuk tugas sekali jalan, pakai `ephemeral=True`. Sandbox akan otomatis terhapus saat di-stop.

Resource custom (hanya untuk create dari image):
```python
from daytona import CreateSandboxFromImageParams, Resources
daytona.create(CreateSandboxFromImageParams(
    image="ubuntu:22.04", resources=Resources(cpu=2, memory=4, disk=8)))
```

### Langkah 3: Kerjakan sesuatu di dalam sandbox

**a. Menjalankan kode**

```python
from daytona import CodeRunParams

# Stateless: setiap panggilan mulai dari interpreter yang bersih
r = sandbox.process.code_run(
    'import sys; print(f"Hello, {sys.argv[1]}!")',
    params=CodeRunParams(argv=["Daytona"], env={"FOO": "BAR"}),
    timeout=5,
)
if r.exit_code != 0:
    print("Gagal:", r.result)

# Stateful: variabel tetap ada antar panggilan (cocok untuk notebook-style agent)
ctx = sandbox.code_interpreter.create_context(cwd="workspace")
sandbox.code_interpreter.run_code("x = 41", context=ctx)
sandbox.code_interpreter.run_code("print(x + 1)", context=ctx,
                                  on_stdout=lambda m: print(m.output))
```

**b. Menjalankan perintah shell**

```python
r = sandbox.process.exec("pytest -q", cwd="workspace/repo", timeout=120)
print(r.exit_code, r.result)
```
> ⚠️ Timeout default `exec` adalah **10 detik**. Selalu set `timeout` untuk build atau test.

**c. Proses jangka panjang (server, watcher) lewat session**

```python
from daytona import SessionExecuteRequest

sandbox.process.create_session("server")
resp = sandbox.process.execute_session_command("server", SessionExecuteRequest(
    command="python3 -m http.server 3000",
    run_async=True,
))
logs = sandbox.process.get_session_command_logs("server", resp.cmd_id)
# ... selesai:
sandbox.process.delete_session("server")
```

**d. File dan Git**

```python
sandbox.fs.upload_file(b"print('hi')", "workspace/main.py")   # dari memori
sandbox.fs.upload_file("local_big.csv", "workspace/data.csv")  # dari file lokal (stream)
content = sandbox.fs.download_file("workspace/output.json")

sandbox.git.clone(url="https://github.com/user/repo.git", path="workspace/repo",
                  branch="develop", username="git", password=GITHUB_TOKEN)
sandbox.git.add("workspace/repo", ["README.md"])
sandbox.git.commit(path="workspace/repo", message="fix: ...",
                   author="Bot", email="bot@example.com")
sandbox.git.push(path="workspace/repo", username="git", password=GITHUB_TOKEN)
```
> Path relatif dihitung dari home user sandbox (`workspace` = `/home/daytona/workspace`). Gunakan `/` di depan untuk path absolut.

**e. Preview web app**

```python
# Untuk akses programatik milik sendiri (token = kredensial SELURUH sandbox!)
p = sandbox.get_preview_link(3000)
requests.get(p.url, headers={"x-daytona-preview-token": p.token})

# Untuk dibagikan ke user/iframe: signed URL, terikat satu port, bisa expire & dicabut
signed = sandbox.create_signed_preview_url(3000, expires_in_seconds=3600)
share(signed.url)
sandbox.expire_signed_preview_url(3000, signed.token)  # cabut lebih awal
```

### Langkah 4: Cleanup yang selalu terjadi

```python
def run_task(task_id, user_id, code):
    sandbox = create_task_sandbox(task_id, user_id)
    try:
        return sandbox.process.code_run(code, timeout=60).result
    finally:
        sandbox.delete()   # fire-and-forget; pakai wait=True, timeout=60 jika perlu memblokir
```

Lapisan pengaman bertingkat (pakai beberapa sekaligus):
1. `try/finally` di kode kamu.
2. `auto_stop_interval` menghentikan sandbox yang idle.
3. `auto_delete_interval` / `ephemeral` membersihkan sandbox yang sudah stopped.
4. `ttl_minutes` menjadi batas keras, bahkan saat sandbox masih berjalan.

Kalau proses kamu digerakkan dari luar dan sandbox tidak terlihat "aktif", panggil `sandbox.refresh_activity()` agar tidak ter-auto-stop.

### Langkah 5: Data persisten dengan Volume

Filesystem sandbox hilang saat sandbox dihapus. Untuk data yang harus bertahan, pakai **volume** (backend S3, FUSE mount).

```python
from daytona import VolumeMount

volume = daytona.volume.get("myapp-data", create=True)

sandbox = daytona.create(CreateSandboxFromSnapshotParams(
    snapshot="myapp-env-v1",
    volumes=[VolumeMount(volume_id=volume.id,
                         mount_path="/home/daytona/data",
                         subpath=f"users/{user_id}")],   # isolasi per tenant
))
```

- **Pola yang direkomendasikan:** satu volume per environment (staging/prod) dengan **`subpath` per user**. Batasnya maksimal 100 volume per organisasi.
- `mount_path` harus absolut dan bukan direktori sistem (`/etc`, `/proc`, …). `subpath` **tanpa** `/` di depan dan tanpa `..`.
- ⚠️ Volume **tidak cocok untuk database** (bukan block storage) dan lebih lambat dari disk lokal. Kerjakan di disk lokal, lalu salin hasil akhirnya ke volume.
- Volume gratis dan tidak dihitung dalam kuota storage.

### Langkah 6: Error handling dan retry

```python
# app/errors.py
import time
from daytona import (DaytonaError, DaytonaNotFoundError, DaytonaRateLimitError)

RETRYABLE = {408, 500, 502, 503, 504}

def with_retry(fn, max_retries=5):
    for attempt in range(max_retries):
        try:
            return fn()
        except DaytonaRateLimitError as e:
            if attempt == max_retries - 1:
                raise
            h = {k.lower(): v for k, v in (e.headers or {}).items()}
            ra = next((v for k, v in h.items() if k.startswith("retry-after")), None)
            time.sleep(int(ra) if ra else 2 ** attempt)
        except DaytonaNotFoundError:
            raise                      # jangan di-retry
        except DaytonaError as e:
            if e.status_code in RETRYABLE and attempt < max_retries - 1:
                time.sleep(2 ** attempt)
                continue
            raise

sandbox = with_retry(lambda: create_task_sandbox("t1", "u1"))
```

| Status | Class | Tindakan |
|---|---|---|
| 400 / 422 | `DaytonaBadRequestError` / `DaytonaUnprocessableEntityError` | Perbaiki parameter, jangan retry |
| 401 / 403 | `DaytonaAuthenticationError` / `DaytonaForbiddenError` | Cek key, scope, dan organisasi |
| 404 / 410 | `DaytonaNotFoundError` / `DaytonaGoneError` | Jangan retry, buat ulang bila perlu |
| 409 | `DaytonaConflictError` | Refresh state, lalu putuskan |
| 429 | `DaytonaRateLimitError` | Tunggu `Retry-After-{throttler}`, lalu backoff |
| 5xx / 408 | `DaytonaInternalServerError`, dll. | Retry dengan backoff |

Atribut error yang berguna untuk logging: `status_code`, `code` (mis. `FILE_NOT_FOUND`, `GIT_AUTH_FAILED`), `source` (`DAYTONA_API` / `DAYTONA_DAEMON` / `DAYTONA_PROXY`), dan `headers`. **Jangan mencocokkan isi `message`**, karena teksnya bisa berubah.

Sandbox dalam state `Error`: cek `sandbox.recoverable`, lalu jalankan `sandbox.recover(timeout=40)`.

### Langkah 7: Skala (banyak sandbox paralel)

```python
import asyncio
from daytona import AsyncDaytona, CreateSandboxFromSnapshotParams

async def run_shard(daytona, i):
    sb = await daytona.create(CreateSandboxFromSnapshotParams(
        snapshot="myapp-env-v1", ephemeral=True))
    try:
        r = await sb.process.exec(f"python3 run.py --shard {i}", timeout=300)
        return r.result
    finally:
        await sb.stop()        # ephemeral: stop = delete

async def main():
    async with AsyncDaytona() as daytona:
        sem = asyncio.Semaphore(50)   # jaga di bawah rate limit create/menit
        async def guarded(i):
            async with sem:
                return await run_shard(daytona, i)
        print(await asyncio.gather(*(guarded(i) for i in range(200))))

asyncio.run(main())
```

- **Snapshot fan-out:** siapkan environment sekali, lalu buat N sandbox dari snapshot yang sama.
- Untuk latensi start yang sangat rendah, pertimbangkan **Warm Pools** (sandbox yang sudah disiapkan sebelumnya).
- Batasi konkurensi: limit pembuatan sandbox adalah 300–600 per menit, tergantung tier.

---

## 5. Lifecycle sandbox

```
Creating → Started ──stop──→ Stopped ──archive──→ Archived
              │  ▲              │                     │
         pause│  │start/resume  └──delete──→ Deleted ◄┘
              ▼  │
            Paused (hanya VM)
```

| Aksi | Container | Linux VM / Windows | GPU |
|---|---|---|---|
| Stop | ✓ (memori hilang, disk tetap) | ✓ | ✓ (sekaligus **dihapus**) |
| Pause / resume (memori tetap) | ✗ | ✓ | ✗ |
| Archive (pindah ke object storage) | ✓ | ✗ | ✗ |
| Fork | ✗ | ✓ | ✗ |
| Snapshot dari sandbox | filesystem saja | filesystem + memori (via API) | filesystem |

Default otomasi:
- **Auto-stop**: 15 menit idle (`0` = mati). Auto-stop **tetap terpicu walaupun ada proses yang berjalan**.
- **Auto-archive**: 7 hari setelah stopped (container saja, maksimal 30 hari).
- **Auto-delete**: tidak aktif secara default (`0` = hapus langsung saat stop, `-1` = nonaktif).
- **TTL**: tidak ada secara default.

Rekomendasi per use case:

| Use case | Setting |
|---|---|
| Eksekusi kode sekali jalan dari LLM | `ephemeral=True`, `auto_stop_interval=5`, `ttl_minutes=30` |
| Sesi agent interaktif | `auto_stop_interval=15–30`, `auto_delete_interval=60`, `ttl_minutes` sesuai durasi sesi |
| Workspace developer jangka panjang | `auto_stop_interval=30`, auto-archive default, tanpa auto-delete |
| Server preview yang harus selalu hidup | `auto_stop_interval=0` (perhatikan biaya!) |
| Job GPU | ephemeral secara bawaan. **Simpan hasil ke volume sebelum stop** |

---

## 6. Keamanan

### 6.1 Secrets: jangan taruh API key di `env_vars`
Secrets disimpan terenkripsi di tingkat organisasi. Sandbox **hanya melihat placeholder** (`dtn_secret_...`). Proxy keluar mengganti placeholder dengan nilai asli **hanya untuk request HTTPS ke host yang ada di allowlist**.

```python
from daytona import CreateSecretParams
daytona.secret.create(CreateSecretParams(
    name="openai-key", value="sk-...", hosts=["api.openai.com"]))   # SELALU isi hosts

daytona.create(CreateSandboxFromSnapshotParams(
    snapshot="myapp-env-v1", secrets={"OPENAI_API_KEY": "openai-key"}))
```

Batasan yang perlu diketahui:
- Substitusi **hanya di header HTTPS** (`Authorization`, `X-Api-Key`). Tidak berlaku untuk body, query string, HTTP biasa, atau placeholder yang sudah di-encode (mis. Basic Auth base64).
- Respons yang berisi nilai asli otomatis di-*scrub* kembali menjadi placeholder.
- Secret tanpa `hosts` bisa dikirim ke host mana saja. **Selalu isi allowlist.**

### 6.2 Firewall (network limits)
```python
daytona.create(CreateSandboxFromSnapshotParams(domain_allow_list="pypi.org,*.github.com"))
daytona.create(CreateSandboxFromSnapshotParams(network_block_all=True))
```
- `network_allow_list` (CIDR), `domain_allow_list`, dan `network_block_all` **saling eksklusif**. Kalau digabung, hasilnya `400`.
- **Tier 1–2:** jaringan dibatasi oleh kebijakan organisasi dan **tidak bisa di-override**. Layanan esensial (GitHub, npm, PyPI) tetap bisa diakses.
- **Tier 3–4:** internet penuh secara default. Kalau kamu memasang allowlist, *semua* tujuan lain diblokir, termasuk PyPI/GitHub, kecuali kamu tambahkan sendiri.

### 6.3 Preview token
- Token dari `get_preview_link()` = **kredensial seluruh sandbox**, termasuk toolbox API (port 2280) dan web terminal (port 22222), dan tidak bisa dicabut. **Jangan dibagikan.**
- Untuk dibagikan, pakai `create_signed_preview_url()`. **Selalu set `expires_in_seconds`** (default hanya 60 detik, rekomendasi 3600, maksimal 86400).
- Setelah stop lalu start, sandbox mendapat token standar baru. Setelah pause/resume, tokennya tetap sama.

### 6.4 Checklist keamanan lainnya
- [ ] API key dengan scope minimal, satu key per environment, dan rutin di-rotasi.
- [ ] `.env` masuk `.gitignore`.
- [ ] Jangan memasukkan kredensial ke dalam snapshot (`Image.env`, `add_local_file`).
- [ ] Jangan set `public=True` pada sandbox yang memuat data sensitif.
- [ ] Gunakan `labels` agar sandbox bisa diaudit dan dibersihkan per user/tugas. Audit Logs juga tersedia di dashboard.

---

## 7. Observability

- **Labels**: `labels={"app": ..., "user": ..., "task": ...}`, lalu filter dengan `daytona.list()`.
- **Log entrypoint**: `sandbox.process.get_entrypoint_logs()`.
- **Log session command**: `sandbox.process.get_session_command_logs(session_id, cmd_id)`.
- **OpenTelemetry**: Daytona bisa mengirim logs, traces, dan metrics sandbox ke collector (lihat halaman *OpenTelemetry Collection*).
- **Webhooks**: berlangganan event perubahan state sandbox. **Lebih baik daripada polling**, karena menghemat rate limit.

---

## 8. Integrasi agent framework

Dokumentasi menyediakan sekitar 60 panduan siap pakai. Pilih yang sesuai stack kamu:

| Stack | Panduan di docs |
|---|---|
| Claude | Claude Agent SDK, Claude Code via CLI, Claude Managed Agents, Two-Agent Coding System |
| OpenAI | Agents SDK + Daytona Sandboxes, Codex SDK, Text-to-SQL, Computer-Use helpers |
| LangChain / LangGraph | Analisis data dengan LangChain, Plan-and-Execute Data Agent |
| Lainnya | Vercel AI SDK, Mastra, Google ADK, AG2, Letta, CopilotKit, Convex, OpenCode, Devin, Cursor, Gemini CLI, Kimi CLI |
| GPU / ML | vLLM, SGLang, TRL (RL), OpenEnv, veRL, HUD, DSPy RLM |

Daytona juga menyediakan **MCP server** (`daytona mcp init` / `daytona mcp start`) supaya agent seperti Claude atau Cursor bisa mengelola sandbox secara langsung, serta **Agent Skills**.

---

## 9. Kuota, rate limit, dan biaya

### Tier

| Tier | vCPU / RAM / Storage | Syarat | Create sandbox/menit |
|---|---|---|---|
| 1 | 10 / 10 GiB* / 30 GiB | Email terverifikasi | 300 |
| 2 | 100 / 200 GiB / 300 GiB | Kartu kredit + top-up $25 | 400 |
| 3 | 250 / 500 GiB / 2.000 GiB | Top-up $500 | 500 |
| 4 | 500 / 1.000 GiB / 5.000 GiB | Top-up $2.000 per 30 hari | 600 |

\* Dokumentasi tidak konsisten: tabel *Tiers* menyebut 10 GiB, sedangkan tabel ringkasan *Limits* menyebut 20 GiB untuk Tier 1. Cek angka pastinya di [dashboard limits](https://app.daytona.io/dashboard/limits).

- Kuota resource dihitung dari sandbox yang **sedang berjalan**. Sandbox stopped/paused/archived membebaskan CPU dan RAM.
- GPU memakai kuota terpisah (region *earth*). Spot GPU butuh Tier 2 atau lebih.
- Monitor header `X-RateLimit-Remaining-{throttler}`.

### Billing (pay-as-you-go, berdasarkan resource yang dipesan)

| State | vCPU | RAM | Disk |
|---|---|---|---|
| Started / Creating / Stopping | ✓ | ✓ | ✓ |
| Stopped / Paused | ✗ | ✗ | ✓ |
| Archived / Deleted | ✗ | ✗ | ✗ |

Tips hemat:
- Matikan sandbox yang idle (auto-stop), dan archive atau hapus sandbox yang sudah stopped.
- Pilih ukuran snapshot sekecil mungkin yang masih cukup.
- Snapshot yang dibuat dari sandbox **tetap ditagih untuk storage**, jadi hapus snapshot lama.
- Reuse sandbox atau pakai warm pool daripada membuat dan menghapus terus-menerus.
- Ada jeda sampai 48 jam sebelum tagihan muncul di dashboard spending.

---

## 10. Anti-pattern yang harus dihindari

| ❌ Jangan | ✅ Lakukan |
|---|---|
| Menjalankan `pip install` di setiap sandbox baru | Build snapshot sekali (Declarative Builder) |
| Membuat sandbox tanpa `auto_stop`/`ttl`/`ephemeral` | Selalu pasang kebijakan lifecycle |
| Menaruh API key di `env_vars` atau di dalam snapshot | Pakai Secrets + `hosts` allowlist |
| Membagikan token dari `get_preview_link()` | Pakai signed preview URL yang punya expiry |
| Menyimpan database di volume | Simpan DB di disk lokal sandbox, backup ke volume |
| `exec("npm run build")` tanpa timeout | Set `timeout` (default hanya 10 detik) atau pakai session async |
| Menjalankan server dengan `exec` biasa | `create_session` + `execute_session_command(run_async=True)` |
| Polling state terus-menerus | Pakai webhooks |
| Retry semua error secara membabi buta | Retry hanya `429`, `408`, dan `5xx`, dengan backoff |
| Image dengan tag `latest` | Tag/digest yang dipin (`python:3.12-slim`, `ubuntu:22.04`) |
| Membuat 1 volume per user | 1 volume per environment + `subpath` per user |

---

## 11. Checklist sebelum production

- [ ] API key production terpisah, scope minimal, tersimpan di secret manager.
- [ ] Snapshot memakai nama berversi dan di-build dari CI.
- [ ] Setiap `create()` memasang `labels` + `auto_stop_interval` + (`ephemeral` atau `auto_delete_interval`) + `ttl_minutes`.
- [ ] `try/finally` dengan `delete()`/`stop()` di setiap jalur kode.
- [ ] Kredensial pihak ketiga lewat Secrets dengan `hosts` allowlist.
- [ ] Firewall: `domain_allow_list` atau `network_block_all` untuk kode tak tepercaya (berlaku efektif di Tier 3+).
- [ ] Error handling per class + retry/backoff untuk 429/5xx.
- [ ] Konkurensi dibatasi semaphore sesuai rate limit tier.
- [ ] Preview dibagikan lewat signed URL dengan `expires_in_seconds` eksplisit.
- [ ] Data penting disalin ke volume (terutama untuk GPU/ephemeral).
- [ ] Monitoring: webhooks/OTel aktif, plus alert untuk lonjakan `429` dan biaya.
- [ ] Job pembersih berkala: `daytona.list()` → hapus sandbox ber-label lama yang terlewat.

---

## Lampiran A: Padanan Python ↔ TypeScript

| Operasi | Python | TypeScript |
|---|---|---|
| Client | `Daytona()` / `AsyncDaytona()` | `new Daytona()` (selalu async) |
| Create | `daytona.create(CreateSandboxFromSnapshotParams(snapshot=...))` | `await daytona.create({ snapshot: ... })` |
| Image | `Image.debian_slim("3.12")`, `Image.base("ubuntu:22.04")` | `Image.base('ubuntu:22.04')` |
| Ambil sandbox | `daytona.get("id-atau-nama")` | `await daytona.get('id-atau-nama')` |
| List | `for s in daytona.list():` | `for await (const s of daytona.list())` |
| Jalankan kode | `sandbox.process.code_run(code)` | `await sandbox.process.codeRun(code)` |
| Shell | `sandbox.process.exec(cmd)` | `await sandbox.process.executeCommand(cmd)` |
| Session | `create_session`, `execute_session_command` | `createSession`, `executeSessionCommand` |
| Upload | `sandbox.fs.upload_file(data, path)` | `await sandbox.fs.uploadFile(Buffer, path)` |
| Preview | `get_preview_link(3000)` | `await sandbox.getPreviewLink(3000)` |
| Volume | `daytona.volume.get(name, create=True)` | `await daytona.volume.get(name, true)` |
| Param lifecycle | `auto_stop_interval`, `ttl_minutes` | `autoStopInterval`, … (camelCase) |
| Error | `DaytonaRateLimitError` | `DaytonaRateLimitError` (`error.headers?.get(...)`) |

## Lampiran B: Peta `daytona-llms-full.txt` (nomor baris)

| Topik | Baris |
|---|---|
| Get started / Authentication | 5 – 566 |
| Sandboxes (create, lifecycle, otomasi) | 567 – 4420 |
| GPU Sandboxes | 8129 – 9256 |
| Persistence / Scale | 9798 – 11417 |
| Snapshots / Warm Pools / Declarative Builder | 11418 – 14009 |
| Volumes / Mount External Storage (S3, R2, GCS, …) | 14010 – 21408 |
| File System / Git / LSP | 21564 – 24491 |
| Process & Code Execution / PTY / Log Streaming | 24492 – 27758 |
| MCP, Computer Use, SSH/VNC/VPN | 27759 – 32057 |
| Preview / Webhooks / Network Limits | 32058 – 33604 |
| Guides (integrasi agent) | 33605 – 49575 |
| Secrets / Audit / OTel / BYOC / Architecture | 49576 – 51590 |
| Organizations / API Keys / SSO / Limits / Billing | 51591 – 53262 |
| Troubleshooting (error class, retry) | 53282 – 54200 |
| SDK Reference: TS / Python / Ruby / Go / Java | 54201 – 104369 |
| CLI / REST API | 104370 – 105396 |
