import { useEffect, useState } from "react";
import { CloudRain, Thermometer, Wind, X } from "lucide-react";
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { WeatherPlanResponse } from "../types.ts";
import { SafeAiText } from "./SafeAiText.tsx";

interface WeatherModalProps {
  open: boolean;
  onClose: () => void;
  defaultLat: number;
  defaultLon: number;
}

const DAY_LABELS = [
  "Hoje",
  "Amanhã",
  "+2 dias",
  "+3 dias",
  "+4 dias",
  "+5 dias",
  "+6 dias",
];

export function WeatherModal({
  open,
  onClose,
  defaultLat,
  defaultLon,
}: WeatherModalProps) {
  const [selectedDay, setSelectedDay] = useState(0);
  const [latInput, setLatInput] = useState(String(defaultLat));
  const [lonInput, setLonInput] = useState(String(defaultLon));
  const [data, setData] = useState<WeatherPlanResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setLatInput(String(defaultLat));
    setLonInput(String(defaultLon));
  }, [defaultLat, defaultLon]);

  async function fetchWeather(day: number, latVal: string, lonVal: string) {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        days_ahead: String(day),
        lat: latVal,
        lon: lonVal,
      });
      const res = await fetch(`/api/weather/plan?${params.toString()}`);
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error || "Falha ao consultar previsão Open-Meteo.");
      }
      setData(json as WeatherPlanResponse);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Erro ao consultar clima.");
      setData(null);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!open) return;
    fetchWeather(selectedDay, latInput, lonInput);
  }, [open, selectedDay]);

  if (!open) return null;

  const avgTemp =
    data && data.slots.length
      ? (data.slots.reduce((s, x) => s + x.temp_c, 0) / data.slots.length).toFixed(1)
      : "--";
  const maxRainProb =
    data && data.slots.length
      ? Math.max(...data.slots.map((x) => x.rain_prob))
      : null;
  const maxWind =
    data && data.slots.length
      ? Math.max(...data.slots.map((x) => x.wind_kmh)).toFixed(1)
      : "--";

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="weather-modal-title"
    >
      <div className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-white/10 bg-[#0d1219] shadow-2xl">
        <div className="flex items-center justify-between border-b border-white/10 px-5 py-4">
          <div>
            <h2
              id="weather-modal-title"
              className="font-display text-lg font-bold text-amber-400"
            >
              Nova Atividade — Clima MTB
            </h2>
            <p className="text-xs text-slate-400">
              Previsão horária Open-Meteo · Recomendação de janela pela IA
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar janela de clima"
            className="flex h-10 w-10 items-center justify-center rounded-lg border border-white/10 text-slate-300 transition-colors hover:bg-white/10 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-5 overflow-y-auto p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1 rounded-lg border border-white/10 bg-black/35 p-1">
              {DAY_LABELS.map((label, idx) => (
                <button
                  key={label}
                  type="button"
                  onClick={() => setSelectedDay(idx)}
                  className={`whitespace-nowrap shrink-0 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                    selectedDay === idx
                      ? "bg-amber-500 text-slate-950"
                      : "text-slate-300 hover:bg-white/10 hover:text-white"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <form
              className="flex items-center gap-2 text-xs"
              onSubmit={(e) => {
                e.preventDefault();
                fetchWeather(selectedDay, latInput, lonInput);
              }}
            >
              <label className="text-slate-400" htmlFor="weather-lat">
                Lat
              </label>
              <input
                id="weather-lat"
                type="text"
                value={latInput}
                onChange={(e) => setLatInput(e.target.value)}
                className="w-24 rounded-md border border-white/10 bg-black/40 px-2 py-1.5 font-mono text-xs text-slate-100 focus:border-amber-400 focus:outline-none"
              />
              <label className="text-slate-400" htmlFor="weather-lon">
                Lon
              </label>
              <input
                id="weather-lon"
                type="text"
                value={lonInput}
                onChange={(e) => setLonInput(e.target.value)}
                className="w-24 rounded-md border border-white/10 bg-black/40 px-2 py-1.5 font-mono text-xs text-slate-100 focus:border-amber-400 focus:outline-none"
              />
              <button
                type="submit"
                className="whitespace-nowrap shrink-0 rounded-md border border-white/15 bg-white/5 px-3 py-1.5 font-medium text-slate-200 transition-colors hover:bg-white/15"
              >
                Atualizar
              </button>
            </form>
          </div>

          {error && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-950/40 px-4 py-3 text-xs text-rose-200">
              {error}
            </div>
          )}

          {loading ? (
            <div className="space-y-3 py-6">
              <div className="h-44 animate-pulse rounded-lg bg-white/5" />
              <div className="h-24 animate-pulse rounded-lg bg-white/5" />
            </div>
          ) : (
            data && (
              <>
                <div className="grid grid-cols-1 gap-3 border-y border-white/10 py-3 sm:grid-cols-3">
                  <div className="flex items-center gap-3">
                    <Thermometer className="h-4 w-4 text-amber-400" aria-hidden="true" />
                    <div>
                      <div className="text-[11px] text-slate-400">
                        Temp. média ({data.date})
                      </div>
                      <div className="font-mono text-base font-semibold tabular-nums text-slate-100">
                        {avgTemp} °C
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-3">
                    <CloudRain className="h-4 w-4 text-sky-400" aria-hidden="true" />
                    <div>
                      <div className="text-[11px] text-slate-400">
                        Pico de prob. chuva
                      </div>
                      <div className="font-mono text-base font-semibold tabular-nums text-slate-100">
                        {maxRainProb ?? "--"}%
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-3">
                    <Wind className="h-4 w-4 text-emerald-400" aria-hidden="true" />
                    <div>
                      <div className="text-[11px] text-slate-400">Vento máximo</div>
                      <div className="font-mono text-base font-semibold tabular-nums text-slate-100">
                        {maxWind} km/h
                      </div>
                    </div>
                  </div>
                </div>

                <div className="h-56 w-full rounded-lg border border-white/10 bg-black/25 p-3">
                  <ResponsiveContainer width="100%" height="100%">
                    <ComposedChart data={data.slots}>
                      <CartesianGrid stroke="rgba(148,163,184,0.12)" strokeDasharray="3 3" />
                      <XAxis
                        dataKey="hourLabel"
                        tick={{ fill: "#94a3b8", fontSize: 11 }}
                        interval={2}
                      />
                      <YAxis
                        yAxisId="left"
                        tick={{ fill: "#94a3b8", fontSize: 11 }}
                        unit="°"
                      />
                      <YAxis
                        yAxisId="right"
                        orientation="right"
                        domain={[0, 100]}
                        tick={{ fill: "#38bdf8", fontSize: 11 }}
                        unit="%"
                      />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: "#0b0f16",
                          borderColor: "rgba(255,255,255,0.15)",
                          borderRadius: 8,
                          fontSize: 12,
                        }}
                      />
                      <Bar
                        yAxisId="right"
                        dataKey="rain_prob"
                        name="Chuva (%)"
                        fill="rgba(56,189,248,0.45)"
                        radius={[3, 3, 0, 0]}
                      />
                      <Line
                        yAxisId="left"
                        type="monotone"
                        dataKey="temp_c"
                        name="Temp (°C)"
                        stroke="#f59e0b"
                        strokeWidth={2}
                        dot={false}
                      />
                      <Line
                        yAxisId="left"
                        type="monotone"
                        dataKey="wind_kmh"
                        name="Vento (km/h)"
                        stroke="#10b981"
                        strokeWidth={1.8}
                        strokeDasharray="4 4"
                        dot={false}
                      />
                    </ComposedChart>
                  </ResponsiveContainer>
                </div>

                <div className="rounded-lg border border-white/10 bg-black/30 p-4">
                  <div className="mb-2 text-xs font-semibold text-amber-400">
                    Parecer da IA — Melhor Janela e Alertas
                  </div>
                  <SafeAiText text={data.advice} />
                </div>
              </>
            )
          )}
        </div>
      </div>
    </div>
  );
}
