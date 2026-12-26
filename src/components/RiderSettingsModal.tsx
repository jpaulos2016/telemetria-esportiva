import { useEffect, useState } from "react";
import { X } from "lucide-react";
import type { RiderSettings } from "../types.ts";

interface RiderSettingsModalProps {
  open: boolean;
  settings: RiderSettings;
  onClose: () => void;
  onSave: (next: RiderSettings) => Promise<void>;
}

export function RiderSettingsModal({
  open,
  settings,
  onClose,
  onSave,
}: RiderSettingsModalProps) {
  const [weightKg, setWeightKg] = useState(String(settings.weightKg));
  const [defaultLat, setDefaultLat] = useState(String(settings.defaultLat));
  const [defaultLon, setDefaultLon] = useState(String(settings.defaultLon));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setWeightKg(String(settings.weightKg));
    setDefaultLat(String(settings.defaultLat));
    setDefaultLon(String(settings.defaultLon));
  }, [settings.weightKg, settings.defaultLat, settings.defaultLon, open]);

  if (!open) return null;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const w = Number(weightKg);
    const lat = Number(defaultLat);
    const lon = Number(defaultLon);
    if (!Number.isFinite(w) || w < 35 || w > 200) {
      setError("Informe um peso válido entre 35 e 200 kg.");
      return;
    }
    if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lon) || lon < -180 || lon > 180) {
      setError("Informe latitude (-90 a 90) e longitude (-180 a 180) válidas.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onSave({ weightKg: w, defaultLat: lat, defaultLon: lon });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Erro ao salvar parâmetros.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="rider-settings-title"
    >
      <div className="w-full max-w-md rounded-xl border border-white/10 bg-[#0d1219] p-5 shadow-2xl">
        <div className="mb-4 flex items-center justify-between">
          <h2 id="rider-settings-title" className="font-display text-lg font-bold text-slate-100">
            Parâmetros do Ciclista
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar parâmetros"
            className="flex h-9 w-9 items-center justify-center rounded-lg border border-white/10 text-slate-300 hover:bg-white/10 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 text-xs">
          <div>
            <label htmlFor="rider-weight" className="mb-1 block text-slate-300">
              Peso corporal (kg) — usado na estimativa de potência sem medidor nativo
            </label>
            <input
              id="rider-weight"
              type="number"
              step="0.1"
              min="35"
              max="200"
              value={weightKg}
              onChange={(e) => setWeightKg(e.target.value)}
              className="w-full rounded-lg border border-white/15 bg-black/40 px-3 py-2 font-mono text-sm text-slate-100 focus:border-emerald-400 focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="rider-lat" className="mb-1 block text-slate-300">
                Latitude padrão
              </label>
              <input
                id="rider-lat"
                type="number"
                step="0.0001"
                value={defaultLat}
                onChange={(e) => setDefaultLat(e.target.value)}
                className="w-full rounded-lg border border-white/15 bg-black/40 px-3 py-2 font-mono text-sm text-slate-100 focus:border-emerald-400 focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="rider-lon" className="mb-1 block text-slate-300">
                Longitude padrão
              </label>
              <input
                id="rider-lon"
                type="number"
                step="0.0001"
                value={defaultLon}
                onChange={(e) => setDefaultLon(e.target.value)}
                className="w-full rounded-lg border border-white/15 bg-black/40 px-3 py-2 font-mono text-sm text-slate-100 focus:border-emerald-400 focus:outline-none"
              />
            </div>
          </div>

          {error && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-rose-200">
              {error}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-white/15 px-4 py-2 font-medium text-slate-300 hover:bg-white/10 hover:text-white"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-emerald-500 px-4 py-2 font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
            >
              {saving ? "Salvando..." : "Salvar"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
