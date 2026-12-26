import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CloudSun,
  Download,
  RefreshCw,
  Send,
  SlidersHorizontal,
  Trash2,
  Upload,
} from "lucide-react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { DebianExportModal } from "./components/DebianExportModal.tsx";
import { RiderSettingsModal } from "./components/RiderSettingsModal.tsx";
import { RouteMap } from "./components/RouteMap.tsx";
import { SafeAiText } from "./components/SafeAiText.tsx";
import { WeatherModal } from "./components/WeatherModal.tsx";
import type {
  Activity,
  ActivityStats,
  RiderSettings,
  RouteComparison,
} from "./types.ts";
import {
  exportActivityCsv,
  exportActivityJson,
  exportActivityReportMarkdown,
  exportHistoryCsv,
} from "./utils/exportTelemetry.ts";

type ProfileMetric = "altitudeM" | "hr" | "power";
type VolumeView = "month" | "year";

interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

const DEFAULT_SETTINGS: RiderSettings = {
  weightKg: 78,
  defaultLat: -22.8583,
  defaultLon: -47.22,
};

function getFatigueLabel(index: number): { label: string; colorClass: string } {
  if (index >= 75) return { label: "Crítica", colorClass: "text-rose-400" };
  if (index >= 55) return { label: "Alta", colorClass: "text-amber-400" };
  if (index >= 30) return { label: "Moderada", colorClass: "text-emerald-300" };
  return { label: "Baixa", colorClass: "text-emerald-400" };
}

function formatDelta(val: number, unit: string, invertGood = false): { text: string; tone: string } {
  const sign = val > 0 ? "+" : "";
  const isNeutral = Math.abs(val) < 0.05;
  if (isNeutral) return { text: `0 ${unit}`, tone: "text-slate-300" };
  const positive = invertGood ? val < 0 : val > 0;
  return {
    text: `${sign}${val} ${unit}`,
    tone: positive ? "text-emerald-400" : "text-amber-400",
  };
}

export default function App() {
  const [activities, setActivities] = useState<Activity[]>([]);
  const [stats, setStats] = useState<ActivityStats>({
    total_activities: 0,
    total_km: 0,
    total_elevation_m: 0,
    total_calories: 0,
    total_duration_min: 0,
    by_month: {},
    by_year: {},
  });
  const [settings, setSettings] = useState<RiderSettings>(DEFAULT_SETTINGS);
  const [selectedActivity, setSelectedActivity] = useState<Activity | null>(null);
  const [comparison, setComparison] = useState<RouteComparison | null>(null);
  const [showComparisonOverlay, setShowComparisonOverlay] = useState(true);

  const [loadingInitial, setLoadingInitial] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [regeneratingReport, setRegeneratingReport] = useState(false);
  const [notice, setNotice] = useState<{ kind: "error" | "warn" | "info"; text: string } | null>(null);

  const [profileMetric, setProfileMetric] = useState<ProfileMetric>("altitudeM");
  const [volumeView, setVolumeView] = useState<VolumeView>("month");

  const [chatInput, setChatInput] = useState("");
  const [chatBusy, setChatBusy] = useState(false);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);

  const [weatherOpen, setWeatherOpen] = useState(false);
  const [debianOpen, setDebianOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [quotaExceeded, setQuotaExceeded] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!exportMenuOpen) return;
    const onDocClick = (ev: MouseEvent) => {
      if (exportMenuRef.current && !exportMenuRef.current.contains(ev.target as Node)) {
        setExportMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [exportMenuOpen]);

  useEffect(() => {
    const handler = () => setQuotaExceeded(true);
    window.addEventListener("gmp-quota-exceeded", handler);
    return () => window.removeEventListener("gmp-quota-exceeded", handler);
  }, []);

  const fetchComparison = useCallback(async (activityId: number) => {
    try {
      const res = await fetch(`/api/activities/${activityId}/comparison`);
      if (!res.ok) {
        setComparison(null);
        return;
      }
      const json = (await res.json()) as { comparison: RouteComparison | null };
      setComparison(json.comparison ?? null);
    } catch {
      setComparison(null);
    }
  }, []);

  const loadAll = useCallback(
    async (preferId?: number) => {
      try {
        const [actsRes, statsRes, setRes] = await Promise.all([
          fetch("/api/activities"),
          fetch("/api/stats"),
          fetch("/api/settings"),
        ]);
        if (!actsRes.ok || !statsRes.ok) {
          throw new Error("Não foi possível carregar os dados do servidor.");
        }
        const acts = (await actsRes.json()) as Activity[];
        const st = (await statsRes.json()) as ActivityStats;
        const cfg = setRes.ok ? ((await setRes.json()) as RiderSettings) : DEFAULT_SETTINGS;

        setActivities(acts);
        setStats(st);
        setSettings(cfg);

        const nextSelected =
          (preferId !== undefined ? acts.find((a) => a.id === preferId) : undefined) ??
          acts[0] ??
          null;
        setSelectedActivity(nextSelected);
        if (nextSelected) {
          fetchComparison(nextSelected.id);
        } else {
          setComparison(null);
        }
      } catch (err) {
        setNotice({
          kind: "error",
          text: err instanceof Error ? err.message : "Erro ao carregar telemetria.",
        });
      } finally {
        setLoadingInitial(false);
      }
    },
    [fetchComparison]
  );

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  function handleSelectActivity(act: Activity) {
    setSelectedActivity(act);
    fetchComparison(act.id);
  }

  async function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    setNotice(null);

    try {
      const formData = new FormData();
      formData.append("file", file);
      const res = await fetch("/api/upload", { method: "POST", body: formData });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error || "Falha ao processar arquivo .FIT.");
      }

      await loadAll(json.id);
      if (json.comparison) {
        setComparison(json.comparison as RouteComparison);
        setShowComparisonOverlay(true);
      }

      if (json.ai_warning) {
        setNotice({ kind: "warn", text: json.ai_warning });
      } else {
        setNotice({
          kind: "info",
          text: `Atividade "${file.name}" importada e analisada.`,
        });
      }
    } catch (err) {
      setNotice({
        kind: "error",
        text: err instanceof Error ? err.message : "Erro ao enviar arquivo .FIT.",
      });
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  async function handleRegenerateReport() {
    if (!selectedActivity) return;
    setRegeneratingReport(true);
    setNotice(null);
    try {
      const res = await fetch(`/api/activities/${selectedActivity.id}/report`, {
        method: "POST",
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error || "Falha ao gerar novo parecer da IA.");
      }
      if (json.activity) {
        setSelectedActivity(json.activity as Activity);
        setActivities((prev) =>
          prev.map((a) => (a.id === json.activity.id ? (json.activity as Activity) : a))
        );
      }
      if (json.comparison) setComparison(json.comparison as RouteComparison);
    } catch (err) {
      setNotice({
        kind: "error",
        text: err instanceof Error ? err.message : "Erro ao consultar IA.",
      });
    } finally {
      setRegeneratingReport(false);
    }
  }

  async function handleDeleteActivity(id: number, e: React.MouseEvent) {
    e.stopPropagation();
    setNotice(null);
    try {
      const res = await fetch(`/api/activities/${id}`, { method: "DELETE" });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        throw new Error(json.error || "Não foi possível excluir a atividade.");
      }
      await loadAll(selectedActivity?.id === id ? undefined : selectedActivity?.id);
    } catch (err) {
      setNotice({
        kind: "error",
        text: err instanceof Error ? err.message : "Erro ao excluir atividade.",
      });
    }
  }

  async function handleAskAi(e: React.FormEvent) {
    e.preventDefault();
    const q = chatInput.trim();
    if (!q || chatBusy) return;
    setChatInput("");
    setChatBusy(true);
    setChatMessages((prev) => [...prev, { role: "user", content: q }]);

    try {
      const res = await fetch("/api/ai/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: q }),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error || "Falha ao consultar o treinador IA.");
      }
      setChatMessages((prev) => [...prev, { role: "assistant", content: json.answer }]);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Erro ao consultar a IA.";
      setChatMessages((prev) => [...prev, { role: "assistant", content: msg }]);
    } finally {
      setChatBusy(false);
    }
  }

  async function handleSaveSettings(next: RiderSettings) {
    const res = await fetch("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(next),
    });
    if (!res.ok) throw new Error("Falha ao salvar parâmetros.");
    const saved = (await res.json()) as RiderSettings;
    setSettings(saved);
  }

  const volumeData = useMemo(() => {
    const src = volumeView === "month" ? stats.by_month : stats.by_year;
    return Object.entries(src).map(([period, km]) => ({ period, km }));
  }, [stats.by_month, stats.by_year, volumeView]);

  const fatigueMeta = selectedActivity
    ? getFatigueLabel(selectedActivity.fatigue_index)
    : { label: "Sem dados", colorClass: "text-slate-400" };

  const activeCenter = selectedActivity
    ? { lat: selectedActivity.start_lat, lng: selectedActivity.start_lon }
    : { lat: settings.defaultLat, lng: settings.defaultLon };

  const profileConfig: Record<
    ProfileMetric,
    { label: string; unit: string; color: string; fill: string }
  > = {
    altitudeM: {
      label: "Altimetria",
      unit: "m",
      color: "#10b981",
      fill: "rgba(16,185,129,0.22)",
    },
    hr: {
      label: "Frequência Cardíaca",
      unit: "bpm",
      color: "#f43f5e",
      fill: "rgba(244,63,94,0.2)",
    },
    power: {
      label: selectedActivity?.power_is_estimated ? "Potência Est." : "Potência",
      unit: "W",
      color: "#f59e0b",
      fill: "rgba(245,158,11,0.2)",
    },
  };

  return (
    <div className="min-h-screen">
      {/* Required Google Maps Platform Demo Key quota banner (Case A) */}
      {quotaExceeded && (
        <div className="sticky top-0 z-50 border-b border-amber-200 bg-amber-50 px-4 py-2.5 text-center text-xs text-amber-900 shadow-sm md:text-sm">
          <span>
            Google Maps Platform quota reached. If you are the app owner, visit{" "}
            <a
              href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
              target="_blank"
              rel="noopener noreferrer"
              className="font-semibold text-amber-950 underline hover:text-amber-800"
            >
              maps developer site
            </a>{" "}
            for instructions to update your account. O mapa está usando OpenStreetMap automaticamente.
          </span>
        </div>
      )}

      {/* Hidden file input shared by header CTA & empty state */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".fit"
        onChange={handleFileChange}
        className="hidden"
        aria-label="Selecionar arquivo .FIT"
      />

      {/* Top Bar Contract: exactly 3 zones separated by gap-8 */}
      <header className="sticky top-0 z-40 border-b border-white/10 bg-[#07090d]/85 backdrop-blur-md">
        <div className="mx-auto flex max-w-[1380px] items-center justify-between gap-8 px-5 py-3.5 md:px-6">
          <a
            href="#overview"
            className="font-display whitespace-nowrap shrink-0 text-lg font-bold tracking-wide text-emerald-400"
          >
            MTB Telemetry AI
          </a>

          <nav className="hidden items-center gap-6 text-sm font-medium text-slate-300 md:flex">
            <a
              href="#overview"
              className="whitespace-nowrap shrink-0 transition-colors hover:text-white"
            >
              Visão Geral
            </a>
            <a
              href="#history"
              className="whitespace-nowrap shrink-0 transition-colors hover:text-white"
            >
              Histórico
            </a>
            <button
              type="button"
              onClick={() => setWeatherOpen(true)}
              className="whitespace-nowrap shrink-0 transition-colors hover:text-amber-300"
            >
              Clima MTB
            </button>
            <button
              type="button"
              onClick={() => setDebianOpen(true)}
              className="whitespace-nowrap shrink-0 transition-colors hover:text-white"
            >
              Debian app.py
            </button>
          </nav>

          <button
            type="button"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-slate-950 transition-colors hover:bg-emerald-400 disabled:opacity-60"
          >
            <Upload className="h-3.5 w-3.5" aria-hidden="true" />
            {uploading ? "Processando..." : "Upload .FIT"}
          </button>
        </div>
      </header>

      <main id="overview" className="mx-auto max-w-[1380px] space-y-6 px-5 py-6 md:px-6">
        {/* Sub-toolbar for secondary actions outside the 3-zone header */}
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-white/10 pb-4">
          <div className="space-y-1">
            <h1 className="font-display text-2xl font-bold tracking-tight text-slate-100 md:text-3xl">
              Painel de Telemetria
            </h1>
            <p className="text-xs text-slate-400">
              {selectedActivity ? (
                <>
                  <span>{selectedActivity.filename}</span>
                  <span aria-hidden="true"> · </span>
                  <span className="font-mono tabular-nums">{selectedActivity.activity_date}</span>
                  <span aria-hidden="true"> · </span>
                  <span className="font-mono tabular-nums">{selectedActivity.distance_km} km</span>
                  <span aria-hidden="true"> · </span>
                  <span className="font-mono tabular-nums">{selectedActivity.elevation_gain_m} m elev.</span>
                </>
              ) : (
                <>
                  <span>Peso de referência: {settings.weightKg} kg</span>
                  <span aria-hidden="true"> · </span>
                  <span className="font-mono tabular-nums">
                    {settings.defaultLat.toFixed(4)}, {settings.defaultLon.toFixed(4)}
                  </span>
                </>
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setWeatherOpen(true)}
              className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-lg bg-amber-500 px-4 py-2 text-xs font-semibold text-slate-950 transition-colors hover:bg-amber-400"
            >
              <CloudSun className="h-3.5 w-3.5" aria-hidden="true" />
              Nova Atividade (Clima)
            </button>
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-lg border border-white/15 bg-[#0e131b]/80 px-3.5 py-2 text-xs font-medium text-slate-200 transition-colors hover:bg-white/10"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
              Parâmetros
            </button>
          </div>
        </div>

        {/* Inline feedback banner */}
        {notice && (
          <div
            className={`flex items-center justify-between gap-4 rounded-lg border px-4 py-2.5 text-xs ${
              notice.kind === "error"
                ? "border-rose-500/40 bg-rose-950/45 text-rose-200"
                : notice.kind === "warn"
                ? "border-amber-500/40 bg-amber-950/40 text-amber-200"
                : "border-emerald-500/40 bg-emerald-950/40 text-emerald-200"
            }`}
          >
            <span>{notice.text}</span>
            <button
              type="button"
              onClick={() => setNotice(null)}
              className="whitespace-nowrap shrink-0 underline opacity-80 hover:opacity-100"
            >
              Dispensar
            </button>
          </div>
        )}

        {/* 6-KPI Telemetry Strip */}
        <section
          aria-label="Indicadores principais de telemetria"
          className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6"
        >
          <div className="rounded-xl border border-white/10 bg-[#0e131b]/85 p-4 backdrop-blur-md">
            <div className="text-xs text-slate-400">Distância Acumulada</div>
            <div className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-emerald-400">
              {stats.total_km}
              <span className="ml-1 text-xs font-medium text-slate-400">km</span>
            </div>
            <div className="mt-1 text-[11px] text-slate-400 tabular-nums">
              {stats.total_activities} {stats.total_activities === 1 ? "pedal" : "pedais"}
            </div>
          </div>

          <div className="rounded-xl border border-white/10 bg-[#0e131b]/85 p-4 backdrop-blur-md">
            <div className="text-xs text-slate-400">FC (Mín / Méd / Máx)</div>
            <div className="mt-2 font-mono text-sm font-semibold tabular-nums text-slate-100">
              {selectedActivity
                ? `${selectedActivity.min_hr} / ${selectedActivity.avg_hr} / ${selectedActivity.max_hr}`
                : "-- / -- / --"}
            </div>
            <div className="mt-1 text-[11px] text-slate-400">bpm</div>
          </div>

          <div className="rounded-xl border border-white/10 bg-[#0e131b]/85 p-4 backdrop-blur-md">
            <div className="text-xs text-slate-400">Cadência (Mín / Méd / Máx)</div>
            <div className="mt-2 font-mono text-sm font-semibold tabular-nums text-slate-100">
              {selectedActivity
                ? `${selectedActivity.min_cadence} / ${selectedActivity.avg_cadence} / ${selectedActivity.max_cadence}`
                : "-- / -- / --"}
            </div>
            <div className="mt-1 text-[11px] text-slate-400">rpm</div>
          </div>

          <div className="rounded-xl border border-white/10 bg-[#0e131b]/85 p-4 backdrop-blur-md">
            <div className="text-xs text-slate-400">
              {selectedActivity && !selectedActivity.power_is_estimated
                ? "Potência (Mín / Méd / Máx)"
                : "Potência Est. (W)"}
            </div>
            <div className="mt-2 font-mono text-sm font-semibold tabular-nums text-slate-100">
              {selectedActivity
                ? `${selectedActivity.min_power} / ${selectedActivity.avg_power} / ${selectedActivity.max_power}`
                : "-- / -- / --"}
            </div>
            <div className="mt-1 text-[11px] text-slate-400">
              {selectedActivity?.power_is_estimated === false ? "Sensor nativo" : "Velocidade + elev."}
            </div>
          </div>

          <div className="rounded-xl border border-white/10 bg-[#0e131b]/85 p-4 backdrop-blur-md">
            <div className="text-xs text-slate-400">Calorias</div>
            <div className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-amber-400">
              {selectedActivity ? selectedActivity.calories : 0}
              <span className="ml-1 text-xs font-medium text-slate-400">kcal</span>
            </div>
            <div className="mt-1 text-[11px] font-mono tabular-nums text-slate-400">
              {selectedActivity ? `${selectedActivity.duration_min} min` : "-- min"}
            </div>
          </div>

          <div className="rounded-xl border border-white/10 bg-[#0e131b]/85 p-4 backdrop-blur-md">
            <div className="text-xs text-slate-400">Esforço / Fadiga</div>
            <div className={`mt-1.5 font-mono text-2xl font-bold tabular-nums ${fatigueMeta.colorClass}`}>
              {selectedActivity ? selectedActivity.fatigue_index : 0}
              <span className="ml-1 text-xs font-medium text-slate-400">/ 100</span>
            </div>
            <div className="mt-1 flex items-center gap-1.5 text-[11px] text-slate-400">
              <span className={fatigueMeta.colorClass}>{fatigueMeta.label}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">
                TRIMP {selectedActivity ? selectedActivity.relative_effort : 0}
              </span>
            </div>
          </div>
        </section>

        {/* Main Workspace Split: 2/3 Map & Profile | 1/3 AI Report & Chat */}
        <section className="grid grid-cols-1 items-stretch gap-5 lg:grid-cols-3">
          <div className="flex flex-col space-y-5 rounded-xl border border-white/10 bg-[#0e131b]/85 p-5 backdrop-blur-md lg:col-span-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-display text-lg font-bold text-slate-100">
                Mapa da Rota
              </h2>
              {selectedActivity && (
                <div className="flex items-center gap-2 text-xs font-mono tabular-nums text-slate-400">
                  <span>Vel. méd {selectedActivity.avg_speed_kmh} km/h</span>
                  <span aria-hidden="true">·</span>
                  <span>Máx {selectedActivity.max_speed_kmh} km/h</span>
                </div>
              )}
            </div>

            <RouteMap
              coordinates={selectedActivity?.coordinates ?? []}
              comparisonCoordinates={comparison?.previous_coordinates ?? null}
              showComparisonOverlay={showComparisonOverlay}
              defaultCenter={activeCenter}
              quotaExceeded={quotaExceeded}
            />

            {/* Spatial Route Comparison (Haversine match) */}
            {comparison && selectedActivity && (
              <div className="space-y-3 border-t border-white/10 pt-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="text-xs">
                    <span className="font-semibold text-emerald-400">
                      Rota repetida detectada
                    </span>
                    <span className="mx-2 text-slate-500" aria-hidden="true">·</span>
                    <span className="text-slate-300">
                      Anterior em{" "}
                      <span className="font-mono tabular-nums">{comparison.previous_date}</span>
                    </span>
                    <span className="mx-2 text-slate-500" aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums text-slate-400">
                      Δ início {comparison.start_delta_m}m / Δ fim {comparison.end_delta_m}m
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowComparisonOverlay((v) => !v)}
                    className={`whitespace-nowrap shrink-0 rounded-md border px-3 py-1 text-xs font-medium transition-colors ${
                      showComparisonOverlay
                        ? "border-amber-500/50 bg-amber-500/15 text-amber-300"
                        : "border-white/15 bg-white/5 text-slate-300 hover:bg-white/10"
                    }`}
                  >
                    {showComparisonOverlay ? "Ocultar traçado anterior" : "Sobrepor traçado anterior"}
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-5">
                  {[
                    { label: "Vel. média", ...formatDelta(comparison.diff_speed_kmh, "km/h") },
                    { label: "FC média", ...formatDelta(comparison.diff_hr_avg, "bpm", true) },
                    { label: "Potência méd.", ...formatDelta(comparison.diff_power_avg, "W") },
                    { label: "Cadência méd.", ...formatDelta(comparison.diff_cadence_avg, "rpm") },
                    { label: "Duração", ...formatDelta(comparison.diff_duration_min, "min", true) },
                  ].map((item) => (
                    <div key={item.label} className="border-t border-white/10 pt-2">
                      <div className="text-[11px] text-slate-400">{item.label}</div>
                      <div className={`mt-0.5 font-mono text-sm font-semibold tabular-nums ${item.tone}`}>
                        {item.text}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Telemetry Profile Chart */}
            {selectedActivity && selectedActivity.telemetry_series.length > 2 && (
              <div className="space-y-3 border-t border-white/10 pt-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold tracking-wide text-slate-200">
                    Perfil de Telemetria ao Longo do Percurso
                  </h3>
                  <div className="flex items-center gap-1 rounded-lg border border-white/10 bg-black/35 p-0.5">
                    {(["altitudeM", "hr", "power"] as const).map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setProfileMetric(m)}
                        className={`whitespace-nowrap shrink-0 rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                          profileMetric === m
                            ? "bg-white/15 text-white"
                            : "text-slate-400 hover:text-slate-200"
                        }`}
                      >
                        {profileConfig[m].label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="h-44 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={selectedActivity.telemetry_series}>
                      <CartesianGrid stroke="rgba(148,163,184,0.1)" strokeDasharray="3 3" />
                      <XAxis
                        dataKey="km"
                        tick={{ fill: "#94a3b8", fontSize: 10 }}
                        unit=" km"
                        minTickGap={28}
                      />
                      <YAxis
                        tick={{ fill: "#94a3b8", fontSize: 10 }}
                        unit={` ${profileConfig[profileMetric].unit}`}
                        width={54}
                      />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: "#0b0f16",
                          borderColor: "rgba(255,255,255,0.15)",
                          borderRadius: 8,
                          fontSize: 12,
                        }}
                      />
                      <Area
                        type="monotone"
                        dataKey={profileMetric}
                        name={profileConfig[profileMetric].label}
                        stroke={profileConfig[profileMetric].color}
                        fill={profileConfig[profileMetric].fill}
                        strokeWidth={2}
                        connectNulls
                        isAnimationActive={false}
                      />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              </div>
            )}
          </div>

          {/* Right Panel: AI Coach Report + Interactive Chat */}
          <aside className="flex flex-col justify-between space-y-5 rounded-xl border border-white/10 bg-[#0e131b]/85 p-5 backdrop-blur-md">
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-display text-lg font-bold text-emerald-400">
                  Relatório da IA
                </h2>
                {selectedActivity && (
                  <div className="flex items-center gap-1.5">
                    <div ref={exportMenuRef} className="relative">
                      <button
                        type="button"
                        onClick={() => setExportMenuOpen((v) => !v)}
                        aria-expanded={exportMenuOpen}
                        aria-haspopup="menu"
                        className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-medium text-emerald-300 transition-colors hover:bg-emerald-500/25"
                      >
                        <Download className="h-3 w-3" aria-hidden="true" />
                        Exportar
                      </button>
                      {exportMenuOpen && (
                        <div
                          role="menu"
                          className="absolute right-0 z-30 mt-1.5 w-52 overflow-hidden rounded-lg border border-white/15 bg-[#0b1018] py-1 shadow-xl"
                        >
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              exportActivityReportMarkdown(selectedActivity, comparison);
                              setExportMenuOpen(false);
                            }}
                            className="flex w-full items-center justify-between px-3 py-2 text-left text-xs text-slate-200 transition-colors hover:bg-white/10"
                          >
                            <span>Parecer + KPIs</span>
                            <span className="font-mono text-[10px] text-emerald-400">.md</span>
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              exportActivityJson(selectedActivity, comparison);
                              setExportMenuOpen(false);
                            }}
                            className="flex w-full items-center justify-between px-3 py-2 text-left text-xs text-slate-200 transition-colors hover:bg-white/10"
                          >
                            <span>Telemetria + IA</span>
                            <span className="font-mono text-[10px] text-amber-400">.json</span>
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              exportActivityCsv(selectedActivity);
                              setExportMenuOpen(false);
                            }}
                            className="flex w-full items-center justify-between px-3 py-2 text-left text-xs text-slate-200 transition-colors hover:bg-white/10"
                          >
                            <span>Série de telemetria</span>
                            <span className="font-mono text-[10px] text-slate-400">.csv</span>
                          </button>
                        </div>
                      )}
                    </div>

                    <button
                      type="button"
                      disabled={regeneratingReport}
                      onClick={handleRegenerateReport}
                      className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-white/15 bg-white/5 px-2.5 py-1 text-[11px] font-medium text-slate-200 transition-colors hover:bg-white/15 disabled:opacity-50"
                    >
                      <RefreshCw
                        className={`h-3 w-3 ${regeneratingReport ? "animate-spin" : ""}`}
                        aria-hidden="true"
                      />
                      {regeneratingReport ? "Analisando" : "Reanalisar"}
                    </button>
                  </div>
                )}
              </div>

              <div className="max-h-[340px] overflow-y-auto rounded-lg border border-white/10 bg-black/30 p-3.5">
                {loadingInitial ? (
                  <div className="space-y-2">
                    <div className="h-3 w-2/3 animate-pulse rounded bg-white/10" />
                    <div className="h-3 w-full animate-pulse rounded bg-white/5" />
                    <div className="h-3 w-5/6 animate-pulse rounded bg-white/5" />
                  </div>
                ) : selectedActivity ? (
                  <SafeAiText text={selectedActivity.ai_report} />
                ) : (
                  <p className="text-[13px] leading-relaxed text-slate-400">
                    Envie um arquivo <span className="font-mono text-slate-200">.fit</span> para
                    gerar o parecer técnico do treinador e fisiologista de MTB com mínimas, médias,
                    máximas, zonas de FC e alertas de fadiga.
                  </p>
                )}
              </div>
            </div>

            <div className="flex flex-1 flex-col justify-end space-y-3 border-t border-white/10 pt-4">
              <h3 className="text-xs font-semibold text-slate-200">
                Consultar IA sobre seu histórico
              </h3>

              {chatMessages.length > 0 && (
                <div className="max-h-56 space-y-3 overflow-y-auto rounded-lg border border-white/10 bg-black/25 p-3">
                  {chatMessages.map((m, idx) => (
                    <div
                      key={idx}
                      className={
                        m.role === "user"
                          ? "border-b border-white/10 pb-2 text-xs font-medium text-amber-300"
                          : "text-xs"
                      }
                    >
                      {m.role === "user" ? (
                        <span>Você: {m.content}</span>
                      ) : (
                        <SafeAiText text={m.content} />
                      )}
                    </div>
                  ))}
                  {chatBusy && (
                    <div className="text-xs text-slate-400">
                      Analisando histórico salvo...
                    </div>
                  )}
                </div>
              )}

              <form onSubmit={handleAskAi} className="flex items-center gap-2">
                <input
                  type="text"
                  value={chatInput}
                  onChange={(e) => setChatInput(e.target.value)}
                  placeholder="Ex.: Estou pronto para pedalar forte amanhã?"
                  className="min-w-0 flex-1 rounded-lg border border-white/15 bg-black/40 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-emerald-400 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={chatBusy || !chatInput.trim()}
                  aria-label="Enviar pergunta para IA"
                  className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg bg-emerald-500 px-3 text-xs font-semibold text-slate-950 transition-colors hover:bg-emerald-400 disabled:opacity-45"
                >
                  <Send className="h-3.5 w-3.5" aria-hidden="true" />
                  Enviar
                </button>
              </form>
            </div>
          </aside>
        </section>

        {/* Bottom Section: Cumulative KM & Activity History */}
        <section id="history" className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          <div className="space-y-4 rounded-xl border border-white/10 bg-[#0e131b]/85 p-5 backdrop-blur-md">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-lg font-bold text-slate-100">
                  Quilometragem Acumulada
                </h2>
                <p className="text-xs font-mono tabular-nums text-slate-400">
                  Total {stats.total_km} km · {stats.total_elevation_m} m elev. ·{" "}
                  {stats.total_calories} kcal
                </p>
              </div>
              <div className="flex items-center gap-1 rounded-lg border border-white/10 bg-black/35 p-0.5">
                <button
                  type="button"
                  onClick={() => setVolumeView("month")}
                  className={`whitespace-nowrap shrink-0 rounded-md px-3 py-1 text-xs font-medium transition-colors ${
                    volumeView === "month"
                      ? "bg-emerald-500 text-slate-950"
                      : "text-slate-300 hover:text-white"
                  }`}
                >
                  Mês a mês
                </button>
                <button
                  type="button"
                  onClick={() => setVolumeView("year")}
                  className={`whitespace-nowrap shrink-0 rounded-md px-3 py-1 text-xs font-medium transition-colors ${
                    volumeView === "year"
                      ? "bg-emerald-500 text-slate-950"
                      : "text-slate-300 hover:text-white"
                  }`}
                >
                  Ano a ano
                </button>
              </div>
            </div>

            <div className="h-56 w-full">
              {volumeData.length === 0 ? (
                <div className="flex h-full items-center justify-center rounded-lg border border-dashed border-white/10 text-xs text-slate-500">
                  O gráfico será exibido assim que você enviar seu primeiro arquivo .FIT.
                </div>
              ) : (
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={volumeData}>
                    <CartesianGrid stroke="rgba(148,163,184,0.12)" strokeDasharray="3 3" />
                    <XAxis dataKey="period" tick={{ fill: "#94a3b8", fontSize: 11 }} />
                    <YAxis tick={{ fill: "#94a3b8", fontSize: 11 }} unit=" km" width={54} />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: "#0b0f16",
                        borderColor: "rgba(255,255,255,0.15)",
                        borderRadius: 8,
                        fontSize: 12,
                      }}
                    />
                    <Bar dataKey="km" name="Distância (km)" fill="#10b981" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              )}
            </div>

            {Object.keys(stats.by_year).length > 0 && (
              <div className="flex flex-wrap items-center gap-3 border-t border-white/10 pt-3 text-xs font-mono tabular-nums text-slate-300">
                <span className="font-sans text-slate-400">Consolidado anual:</span>
                {Object.entries(stats.by_year).map(([year, km], idx) => (
                  <span key={year} className="inline-flex items-center gap-3">
                    {idx > 0 && (
                      <span className="text-slate-600" aria-hidden="true">
                        ·
                      </span>
                    )}
                    <span>
                      {year}: <strong className="text-emerald-400">{km} km</strong>
                    </span>
                  </span>
                ))}
              </div>
            )}
          </div>

          <div className="space-y-4 rounded-xl border border-white/10 bg-[#0e131b]/85 p-5 backdrop-blur-md">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="font-display text-lg font-bold text-slate-100">
                Atividades Armazenadas
              </h2>
              <div className="flex items-center gap-3">
                {activities.length > 0 && (
                  <button
                    type="button"
                    onClick={() => exportHistoryCsv(activities)}
                    className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-white/15 bg-white/5 px-2.5 py-1 text-xs font-medium text-slate-200 transition-colors hover:bg-white/15"
                  >
                    <Download className="h-3 w-3" aria-hidden="true" />
                    Exportar CSV
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setDebianOpen(true)}
                  className="whitespace-nowrap shrink-0 text-xs font-medium text-emerald-400 underline-offset-4 hover:underline"
                >
                  Exportar app.py (Debian 13)
                </button>
              </div>
            </div>

            {loadingInitial ? (
              <div className="space-y-2">
                <div className="h-12 animate-pulse rounded-lg bg-white/5" />
                <div className="h-12 animate-pulse rounded-lg bg-white/5" />
              </div>
            ) : activities.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-white/15 py-12 text-center">
                <p className="max-w-xs text-xs text-slate-400">
                  Nenhuma atividade registrada ainda. Envie um arquivo{" "}
                  <span className="font-mono text-slate-200">.fit</span> exportado do Garmin,
                  Wahoo, Bryton ou Strava para começar.
                </p>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-2 rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-slate-950 transition-colors hover:bg-emerald-400"
                >
                  <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                  Enviar primeiro .FIT
                </button>
              </div>
            ) : (
              <div className="max-h-72 divide-y divide-white/10 overflow-y-auto pr-1">
                {activities.map((a) => {
                  const isActive = selectedActivity?.id === a.id;
                  const fMeta = getFatigueLabel(a.fatigue_index);
                  return (
                    <div
                      key={a.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => handleSelectActivity(a)}
                      onKeyDown={(ev) => {
                        if (ev.key === "Enter" || ev.key === " ") {
                          ev.preventDefault();
                          handleSelectActivity(a);
                        }
                      }}
                      className={`flex cursor-pointer items-center justify-between gap-3 px-2.5 py-3 text-left text-xs transition-colors ${
                        isActive ? "bg-emerald-500/10" : "hover:bg-white/5"
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 truncate font-medium text-slate-100">
                          <span className="font-mono tabular-nums">{a.activity_date}</span>
                          <span aria-hidden="true" className="text-slate-600">
                            ·
                          </span>
                          <span className="font-mono tabular-nums text-emerald-400">
                            {a.distance_km} km
                          </span>
                        </div>
                        <div className="mt-0.5 truncate font-mono text-[11px] tabular-nums text-slate-400">
                          FC {a.avg_hr} bpm · {a.avg_speed_kmh} km/h · {a.elevation_gain_m} m ·{" "}
                          {a.avg_power} W
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-3">
                        <span className={`font-mono font-semibold tabular-nums ${fMeta.colorClass}`}>
                          {a.fatigue_index}
                        </span>
                        <button
                          type="button"
                          onClick={(ev) => handleDeleteActivity(a.id, ev)}
                          aria-label={`Excluir atividade ${a.filename}`}
                          className="rounded-md p-1.5 text-slate-400 transition-colors hover:bg-rose-500/15 hover:text-rose-400"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>
      </main>

      <WeatherModal
        open={weatherOpen}
        onClose={() => setWeatherOpen(false)}
        defaultLat={activeCenter.lat}
        defaultLon={activeCenter.lng}
      />

      <DebianExportModal
        open={debianOpen}
        onClose={() => setDebianOpen(false)}
      />

      <RiderSettingsModal
        open={settingsOpen}
        settings={settings}
        onClose={() => setSettingsOpen(false)}
        onSave={handleSaveSettings}
      />
    </div>
  );
}
