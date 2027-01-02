import { useEffect, useState } from "react";
import { api } from "./api";

type Settings = {
  trace: boolean;
  sampleRate: number;
  evaluate: boolean;
  protect: "off" | "monitor" | "enforce";
};
type Response = {
  settings: Settings;
  traceAvailable: boolean;
  protectAvailable: boolean;
  enforceAvailable: boolean;
};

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
  const { settings, traceAvailable, protectAvailable, enforceAvailable } = data;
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
        await api(path, { method: "PUT", body: JSON.stringify(settings) });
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
            : "Ekspor belum tersedia. Periksa organisasi uji dan konfigurasi collector di server."}</small>
        </span>
      </label>
      <label>Persentase run yang direkam (%)
        <input type="number" min="0" max="100" step="any" required value={percent}
          disabled={saving || !settings.trace || !traceAvailable}
          onChange={e => { setPercent(e.target.value); change({ sampleRate: Number(e.target.value) / 100 }); }} />
      </label>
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
          <option value="enforce" disabled={!enforceAvailable}>Terapkan aturan</option>
        </select>
      </label>
      <small className="muted">{!protectAvailable ? "Protect dinonaktifkan di produksi." :
        settings.protect === "monitor" ? "Catat kecocokan aturan tanpa memblokir tindakan." :
        !enforceAvailable ? "Pilih aturan di server untuk mengaktifkan penegakan." :
        settings.protect === "enforce" ? "Aturan server dapat menahan atau menolak tindakan." : "Pemeriksaan tambahan nonaktif."}</small>
      <div className="row">
        <button type="submit" disabled={saving}>{saving ? "Menyimpan…" : "Simpan kualitas"}</button>
        {saved && <span role="status">Tersimpan</span>}
      </div>
      {error && <span role="alert" className="error">{error}</span>}
    </form>
  );
}
