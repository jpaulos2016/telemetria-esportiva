import type { Activity, RouteComparison } from "../types.ts";

function sanitizeFilename(name: string): string {
  return name
    .replace(/\.fit$/i, "")
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 60) || "atividade_mtb";
}

function escapeCsvCell(value: unknown): string {
  const str = String(value ?? "");
  // Neutralize spreadsheet formula prefixes
  const safe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  if (/[",\r\n;]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

function triggerDownload(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function exportActivityReportMarkdown(
  activity: Activity,
  comparison: RouteComparison | null
): void {
  const lines = [
    `# Relatório de Telemetria MTB — ${activity.activity_date}`,
    "",
    `- **Arquivo:** ${activity.filename}`,
    `- **Distância:** ${activity.distance_km} km`,
    `- **Duração:** ${activity.duration_min} min`,
    `- **Ganho de elevação:** ${activity.elevation_gain_m} m`,
    `- **Velocidade (média / máxima):** ${activity.avg_speed_kmh} / ${activity.max_speed_kmh} km/h`,
    `- **Frequência Cardíaca (mín / méd / máx):** ${activity.min_hr} / ${activity.avg_hr} / ${activity.max_hr} bpm`,
    `- **Cadência (mín / méd / máx):** ${activity.min_cadence} / ${activity.avg_cadence} / ${activity.max_cadence} rpm`,
    `- **Potência ${activity.power_is_estimated ? "estimada" : "medida"} (mín / méd / máx):** ${activity.min_power} / ${activity.avg_power} / ${activity.max_power} W`,
    `- **Calorias:** ${activity.calories} kcal`,
    `- **Esforço Relativo (TRIMP simplificado):** ${activity.relative_effort}`,
    `- **Índice de Fadiga:** ${activity.fatigue_index} / 100`,
    `- **Coordenadas Início:** ${activity.start_lat}, ${activity.start_lon}`,
    `- **Coordenadas Fim:** ${activity.end_lat}, ${activity.end_lon}`,
  ];

  if (comparison) {
    lines.push(
      "",
      "## Comparação com Rota Repetida",
      "",
      `- **Atividade anterior:** ${comparison.previous_date} (${comparison.previous_filename})`,
      `- **Δ Velocidade média:** ${comparison.diff_speed_kmh >= 0 ? "+" : ""}${comparison.diff_speed_kmh} km/h`,
      `- **Δ FC média:** ${comparison.diff_hr_avg >= 0 ? "+" : ""}${comparison.diff_hr_avg} bpm`,
      `- **Δ Potência média:** ${comparison.diff_power_avg >= 0 ? "+" : ""}${comparison.diff_power_avg} W`,
      `- **Δ Cadência média:** ${comparison.diff_cadence_avg >= 0 ? "+" : ""}${comparison.diff_cadence_avg} rpm`,
      `- **Δ Duração:** ${comparison.diff_duration_min >= 0 ? "+" : ""}${comparison.diff_duration_min} min`
    );
  }

  lines.push(
    "",
    "## Parecer Técnico da IA",
    "",
    activity.ai_report || "Sem parecer disponível."
  );

  const dateSlug = activity.activity_date.slice(0, 10) || "mtb";
  const file = `relatorio_${dateSlug}_${sanitizeFilename(activity.filename)}.md`;
  triggerDownload(file, lines.join("\n"), "text/markdown;charset=utf-8");
}

export function exportActivityJson(
  activity: Activity,
  comparison: RouteComparison | null
): void {
  const payload = {
    exported_at: new Date().toISOString(),
    activity,
    comparison,
  };
  const dateSlug = activity.activity_date.slice(0, 10) || "mtb";
  const file = `telemetria_${dateSlug}_${sanitizeFilename(activity.filename)}.json`;
  triggerDownload(file, JSON.stringify(payload, null, 2), "application/json;charset=utf-8");
}

export function exportActivityCsv(activity: Activity): void {
  const rows: string[] = [];
  if (activity.telemetry_series && activity.telemetry_series.length > 0) {
    rows.push(
      ["km", "fc_bpm", "cadencia_rpm", "potencia_w", "velocidade_kmh", "altitude_m"].join(",")
    );
    for (const pt of activity.telemetry_series) {
      rows.push(
        [
          pt.km,
          pt.hr ?? "",
          pt.cadence ?? "",
          pt.power ?? "",
          pt.speedKmh ?? "",
          pt.altitudeM ?? "",
        ]
          .map(escapeCsvCell)
          .join(",")
      );
    }
  } else {
    rows.push(
      [
        "data",
        "arquivo",
        "distancia_km",
        "duracao_min",
        "elevacao_m",
        "vel_med_kmh",
        "vel_max_kmh",
        "fc_min",
        "fc_med",
        "fc_max",
        "cad_min",
        "cad_med",
        "cad_max",
        "pot_min_w",
        "pot_med_w",
        "pot_max_w",
        "calorias",
        "esforco_relativo",
        "fadiga_0_100",
        "parecer_ia",
      ].join(",")
    );
    rows.push(
      [
        activity.activity_date,
        activity.filename,
        activity.distance_km,
        activity.duration_min,
        activity.elevation_gain_m,
        activity.avg_speed_kmh,
        activity.max_speed_kmh,
        activity.min_hr,
        activity.avg_hr,
        activity.max_hr,
        activity.min_cadence,
        activity.avg_cadence,
        activity.max_cadence,
        activity.min_power,
        activity.avg_power,
        activity.max_power,
        activity.calories,
        activity.relative_effort,
        activity.fatigue_index,
        activity.ai_report,
      ]
        .map(escapeCsvCell)
        .join(",")
    );
  }

  const dateSlug = activity.activity_date.slice(0, 10) || "mtb";
  const file = `telemetria_${dateSlug}_${sanitizeFilename(activity.filename)}.csv`;
  // UTF-8 BOM for proper accent handling in Excel
  triggerDownload(file, `\uFEFF${rows.join("\r\n")}`, "text/csv;charset=utf-8");
}

export function exportHistoryCsv(activities: Activity[]): void {
  const header = [
    "id",
    "data",
    "arquivo",
    "distancia_km",
    "duracao_min",
    "elevacao_m",
    "vel_med_kmh",
    "vel_max_kmh",
    "fc_min",
    "fc_med",
    "fc_max",
    "cad_min",
    "cad_med",
    "cad_max",
    "pot_min_w",
    "pot_med_w",
    "pot_max_w",
    "potencia_estimada",
    "calorias",
    "esforco_relativo",
    "fadiga_0_100",
    "parecer_ia",
  ].join(",");

  const rows = [header];
  for (const a of activities) {
    rows.push(
      [
        a.id,
        a.activity_date,
        a.filename,
        a.distance_km,
        a.duration_min,
        a.elevation_gain_m,
        a.avg_speed_kmh,
        a.max_speed_kmh,
        a.min_hr,
        a.avg_hr,
        a.max_hr,
        a.min_cadence,
        a.avg_cadence,
        a.max_cadence,
        a.min_power,
        a.avg_power,
        a.max_power,
        a.power_is_estimated ? "sim" : "nao",
        a.calories,
        a.relative_effort,
        a.fatigue_index,
        a.ai_report,
      ]
        .map(escapeCsvCell)
        .join(",")
    );
  }

  const today = new Date().toISOString().slice(0, 10);
  triggerDownload(
    `historico_mtb_telemetria_${today}.csv`,
    `\uFEFF${rows.join("\r\n")}`,
    "text/csv;charset=utf-8"
  );
}
