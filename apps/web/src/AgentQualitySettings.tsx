import { useEffect, useState } from "react";
import { api } from "./api";

type Settings = {
  trace: boolean;
  sampleRate: number;
  evaluate: boolean;
  protect: "off" | "monitor" | "enforce";
  rules: string[];
};
type Response = {
  settings: Settings;
  traceAvailable: boolean;
  protectAvailable: boolean;
};
const rules = [
  ["synthetic-secret", "Blokir input uji", "Tolak pesan berisi FI_DUMMY_ diikuti angka sebelum dikirim ke model."],
  ["synthetic-output", "Blokir output uji", "Tahan jawaban sampai diperiksa. Tolak jika berisi FI_DUMMY_ diikuti angka."],
  ["destructive-shell", "Minta persetujuan perintah berisiko", "Tinjau perintah seperti rm -rf dan DROP DATABASE sebelum dijalankan."],
] as const;

export default function AgentQualitySettings({ agentId }: { agentId: string }) {
  const path = `/api/agents/${agentId}/quality`;
  const [data, setData] = useState<Response>();
  const [percent, setPercent] = useState("");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    api<Response>(path, { signal: controller.signal }).then((value) => {
      if (controller.signal.aborted) return;
      setData(value);
      setPercent(String(Number((value.settings.sampleRate * 100).toFixed(8))));
    }).catch(() => {
      if (!controller.signal.aborted) setError("Pengaturan kualitas gagal dimuat. Buka ulang pengaturan.");
    });
    return () => controller.abort();
  }, [path]);
  if (!data) return error ? <p role="alert" className="error">{error}</p> : <p role="status">Memuat pengaturan…</p>;
  const { settings, traceAvailable, protectAvailable } = data;
  const enforce = protectAvailable && settings.protect === "enforce";
  const needsRule = enforce && !settings.rules.length;
  function change(patch: Partial<Settings>) {
    setSaved(false);
    setError("");
    setData(current => current && { ...current, settings: { ...current.settings, ...patch } });
  }
  return (
    <form className="col" onSubmit={async event => {
      event.preventDefault();
      setSaving(true);
      setError("");
      try {
        await api(path, { method: "PUT", body: JSON.stringify({
          ...settings, trace: traceAvailable && settings.trace,
          protect: protectAvailable ? settings.protect : "off",
        }) });
        setSaved(true);
      } catch {
        setError("Pengaturan belum tersimpan. Coba lagi.");
      } finally {
        setSaving(false);
      }
    }}>
      <label className="check-row">
        <input type="checkbox" disabled={saving || !traceAvailable} checked={traceAvailable && settings.trace}
          onChange={e => change({ trace: e.target.checked })} />
        <span><strong>Trace Future AGI</strong>
          <small className="muted">{traceAvailable
            ? "Kirim metadata model dan tool tanpa isi pesan."
            : "Trace memerlukan server nonproduksi, konfigurasi Future AGI lengkap dan tracing SDK nonaktif."}</small>
        </span>
      </label>
      <label>Persentase run yang direkam (%)
        <input type="number" min="0" max="100" step="any" required value={percent}
          disabled={saving || !settings.trace || !traceAvailable}
          onChange={e => { setPercent(e.target.value); change({ sampleRate: Number(e.target.value) / 100 }); }} />
      </label>
      {traceAvailable && settings.trace && settings.sampleRate === 0 &&
        <small role="status">Isi persentase di atas 0 agar run direkam.</small>}
      <label className="check-row">
        <input type="checkbox" checked={settings.evaluate} disabled={saving}
          onChange={e => change({ evaluate: e.target.checked })} />
        <span><strong>Evaluasi otomatis</strong>
          <small className="muted">Periksa run dashboard yang selesai dalam 24 jam terakhir.</small>
        </span>
      </label>
      <label>Mode Protect
        <select disabled={saving || !protectAvailable} value={protectAvailable ? settings.protect : "off"}
          onChange={e => change({ protect: e.target.value as Settings["protect"] })}>
          <option value="off">Nonaktif</option>
          <option value="monitor">Pantau</option>
          <option value="enforce">Terapkan aturan</option>
        </select>
      </label>
      <small className="muted">{!protectAvailable ? "Protect dinonaktifkan di produksi." :
        settings.protect === "monitor" ? "Catat kecocokan aturan tanpa memblokir tindakan." :
        enforce ? "Hanya aturan yang dicentang akan diterapkan pada agent ini." : "Pemeriksaan tambahan nonaktif."}</small>
      {enforce && <fieldset className="scope-fieldset" disabled={saving}>
        <legend>Aturan Protect</legend>
        {rules.map(([id, title, detail]) => (
          <label className="check-row" key={id}>
            <input type="checkbox" checked={settings.rules.includes(id)}
              onChange={e => change({ rules: e.target.checked
                ? [...settings.rules, id] : settings.rules.filter(rule => rule !== id) })} />
            <span><strong>{title}</strong><small className="muted">{detail}</small></span>
          </label>
        ))}
        {needsRule && <small role="status">Pilih minimal satu aturan untuk menyimpan.</small>}
      </fieldset>}
      <div className="row">
        <button type="submit" disabled={saving || needsRule}>{saving ? "Menyimpan…" : "Simpan kualitas"}</button>
        {saved && <span role="status">Tersimpan</span>}
      </div>
      {error && <span role="alert" className="error">{error}</span>}
    </form>
  );
}
