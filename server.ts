import "dotenv/config";
import express, { type Request, type Response } from "express";
import multer from "multer";
import path from "node:path";
import fs from "node:fs";
import { createServer as createViteServer } from "vite";
import { generateMtbAnalysis } from "./server/ai.ts";
import { DEBIAN_APP_PY, DEBIAN_SETUP_GUIDE, DEBIAN_SYSTEMD_UNIT } from "./server/debianAppPy.ts";
import { parseFitBuffer } from "./server/fitParser.ts";
import {
  buildComparison,
  deleteActivity,
  getActivityById,
  getSettings,
  getStats,
  insertActivity,
  listActivities,
  updateActivityReport,
  updateSettings,
} from "./server/store.ts";
import type { Activity, RouteComparison, WeatherSlot } from "./src/types.ts";

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.use(express.json({ limit: "2mb" }));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 },
});

function buildActivityPrompt(
  data: Omit<Activity, "id" | "created_at" | "ai_report"> | Activity,
  comparison: RouteComparison | null
): string {
  const lines = [
    "Analise este pedal de Mountain Bike:",
    `- Arquivo: ${data.filename} | Data: ${data.activity_date}`,
    `- Distância: ${data.distance_km} km | Duração: ${data.duration_min} min | Ganho de elevação: ${data.elevation_gain_m} m`,
    `- Velocidade média / máxima: ${data.avg_speed_kmh} / ${data.max_speed_kmh} km/h`,
    `- Frequência Cardíaca (mín / méd / máx): ${data.min_hr} / ${data.avg_hr} / ${data.max_hr} bpm`,
    `- Cadência (mín / méd / máx): ${data.min_cadence} / ${data.avg_cadence} / ${data.max_cadence} rpm`,
    `- Potência ${data.power_is_estimated ? "estimada" : "medida"} (mín / méd / máx): ${data.min_power} / ${data.avg_power} / ${data.max_power} W`,
    `- Calorias: ${data.calories} kcal | Esforço Relativo (TRIMP simplificado): ${data.relative_effort} | Índice de Fadiga: ${data.fatigue_index}/100`,
  ];

  if (comparison) {
    lines.push(
      "",
      `Comparação com rota repetida anterior (${comparison.previous_date}, ${comparison.previous_filename}):`,
      `- Diferença de velocidade média: ${comparison.diff_speed_kmh >= 0 ? "+" : ""}${comparison.diff_speed_kmh} km/h`,
      `- Diferença de FC média: ${comparison.diff_hr_avg >= 0 ? "+" : ""}${comparison.diff_hr_avg} bpm`,
      `- Diferença de potência média: ${comparison.diff_power_avg >= 0 ? "+" : ""}${comparison.diff_power_avg} W`,
      `- Diferença de cadência média: ${comparison.diff_cadence_avg >= 0 ? "+" : ""}${comparison.diff_cadence_avg} rpm`,
      `- Diferença de duração: ${comparison.diff_duration_min >= 0 ? "+" : ""}${comparison.diff_duration_min} min`
    );
  }

  lines.push(
    "",
    "Gere um parecer técnico em tópicos curtos organizados em: Desempenho, Zonas de FC e Fadiga, Evolução na Rota (se houver comparação) e Alertas de Saúde/Recuperação."
  );

  return lines.join("\n");
}

function extractApiError(err: unknown): { status: number; message: string } {
  const rawMsg = err instanceof Error ? err.message : String(err);
  if (rawMsg.includes("GEMINI_API_KEY")) {
    return { status: 503, message: rawMsg };
  }
  if (rawMsg.includes("429") || rawMsg.includes("RESOURCE_EXHAUSTED")) {
    return {
      status: 429,
      message: "Cota da Gemini API excedida. Verifique o limite no painel Settings > Secrets.",
    };
  }
  if (rawMsg.includes("403") || rawMsg.includes("PERMISSION_DENIED") || rawMsg.includes("API_KEY_INVALID")) {
    return {
      status: 403,
      message: "Chave da Gemini API inválida ou sem permissão. Verifique em Settings > Secrets.",
    };
  }
  return { status: 500, message: rawMsg || "Erro interno no servidor." };
}

// ==========================================
// ROTAS REST DA API
// ==========================================

app.get("/api/settings", (_req: Request, res: Response) => {
  res.json(getSettings());
});

app.put("/api/settings", (req: Request, res: Response) => {
  const { weightKg, defaultLat, defaultLon } = req.body ?? {};
  const next = updateSettings({
    weightKg: typeof weightKg === "number" ? weightKg : undefined,
    defaultLat: typeof defaultLat === "number" ? defaultLat : undefined,
    defaultLon: typeof defaultLon === "number" ? defaultLon : undefined,
  });
  res.json(next);
});

app.get("/api/activities", (_req: Request, res: Response) => {
  res.json(listActivities());
});

app.get("/api/activities/:id/comparison", (req: Request, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: "ID de atividade inválido." });
    return;
  }
  const target = getActivityById(id);
  if (!target) {
    res.status(404).json({ error: "Atividade não encontrada." });
    return;
  }
  res.json({ comparison: buildComparison(target, target.id) });
});

app.post("/api/activities/:id/report", async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: "ID de atividade inválido." });
    return;
  }
  const target = getActivityById(id);
  if (!target) {
    res.status(404).json({ error: "Atividade não encontrada." });
    return;
  }
  try {
    const comparison = buildComparison(target, target.id);
    const report = await generateMtbAnalysis(buildActivityPrompt(target, comparison));
    const updated = updateActivityReport(target.id, report);
    res.json({ activity: updated, comparison, ai_report: report });
  } catch (err) {
    const { status, message } = extractApiError(err);
    res.status(status).json({ error: message });
  }
});

app.delete("/api/activities/:id", (req: Request, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: "ID de atividade inválido." });
    return;
  }
  const deleted = deleteActivity(id);
  if (!deleted) {
    res.status(404).json({ error: "Atividade não encontrada." });
    return;
  }
  res.json({ deleted: true, id });
});

app.get("/api/stats", (_req: Request, res: Response) => {
  res.json(getStats());
});

app.post("/api/upload", upload.single("file"), async (req: Request, res: Response) => {
  const file = req.file;
  if (!file) {
    res.status(400).json({ error: "Nenhum arquivo enviado." });
    return;
  }
  const safeName = path.basename(file.originalname || "atividade.fit");
  if (!safeName.toLowerCase().endsWith(".fit")) {
    res.status(400).json({ error: "Envie um arquivo válido com extensão .fit." });
    return;
  }

  let parsed: Omit<Activity, "id" | "created_at" | "ai_report">;
  try {
    parsed = await parseFitBuffer(file.buffer, safeName, getSettings());
  } catch (err) {
    const message = err instanceof Error ? err.message : "Falha ao ler arquivo .FIT.";
    res.status(400).json({ error: message });
    return;
  }

  const comparison = buildComparison(parsed);
  let aiReport = "";
  let aiWarning: string | undefined;

  try {
    aiReport = await generateMtbAnalysis(buildActivityPrompt(parsed, comparison));
  } catch (err) {
    const info = extractApiError(err);
    aiWarning = info.message;
    aiReport = `Atividade salva com sucesso, mas não foi possível gerar o parecer automático agora: ${info.message}`;
  }

  const saved = insertActivity({
    ...parsed,
    ai_report: aiReport,
  });

  res.json({
    id: saved.id,
    activity: saved,
    comparison,
    ai_report: aiReport,
    ai_warning: aiWarning,
  });
});

app.post("/api/ai/chat", async (req: Request, res: Response) => {
  const question = typeof req.body?.question === "string" ? req.body.question.trim() : "";
  if (!question) {
    res.status(400).json({ error: "Digite uma pergunta para consultar a IA." });
    return;
  }
  if (question.length > 1500) {
    res.status(400).json({ error: "Pergunta muito longa (máximo de 1500 caracteres)." });
    return;
  }

  const recent = listActivities()
    .slice(0, 20)
    .map((a) => ({
      data: a.activity_date,
      arquivo: a.filename,
      distancia_km: a.distance_km,
      duracao_min: a.duration_min,
      elevacao_m: a.elevation_gain_m,
      vel_med_kmh: a.avg_speed_kmh,
      vel_max_kmh: a.max_speed_kmh,
      fc_min_med_max: `${a.min_hr}/${a.avg_hr}/${a.max_hr}`,
      cad_min_med_max: `${a.min_cadence}/${a.avg_cadence}/${a.max_cadence}`,
      pot_min_med_max_w: `${a.min_power}/${a.avg_power}/${a.max_power}`,
      calorias: a.calories,
      esforco_relativo: a.relative_effort,
      fadiga_0_100: a.fatigue_index,
    }));

  const stats = getStats();
  const prompt = [
    `Resumo acumulado: ${stats.total_activities} atividades, ${stats.total_km} km, ${stats.total_elevation_m} m de elevação acumulada.`,
    `Histórico recente (até 20 pedais): ${JSON.stringify(recent)}`,
    "",
    `Pergunta do ciclista: ${question}`,
    "Responda baseando-se exclusivamente nos dados reais armazenados acima (se ainda não houver atividades, avise de forma direta e dê orientações gerais úteis para MTB).",
  ].join("\n");

  try {
    const answer = await generateMtbAnalysis(prompt);
    res.json({ answer });
  } catch (err) {
    const { status, message } = extractApiError(err);
    res.status(status).json({ error: message });
  }
});

app.get("/api/weather/plan", async (req: Request, res: Response) => {
  const settings = getSettings();
  const daysRaw = Number(req.query.days_ahead ?? 0);
  const daysAhead = Number.isInteger(daysRaw) ? Math.max(0, Math.min(6, daysRaw)) : 0;

  const latParam = req.query.lat !== undefined ? Number(req.query.lat) : settings.defaultLat;
  const lonParam = req.query.lon !== undefined ? Number(req.query.lon) : settings.defaultLon;
  const lat = Number.isFinite(latParam) && latParam >= -90 && latParam <= 90 ? latParam : settings.defaultLat;
  const lon = Number.isFinite(lonParam) && lonParam >= -180 && lonParam <= 180 ? lonParam : settings.defaultLon;

  const url = new URL("https://api.open-meteo.com/v1/forecast");
  url.searchParams.set("latitude", String(lat));
  url.searchParams.set("longitude", String(lon));
  url.searchParams.set("hourly", "temperature_2m,precipitation_probability,precipitation,wind_speed_10m");
  url.searchParams.set("timezone", "America/Sao_Paulo");
  url.searchParams.set("forecast_days", "7");

  let slots: WeatherSlot[] = [];
  let targetDate = "Hoje";

  try {
    const weatherResp = await fetch(url.toString(), { signal: AbortSignal.timeout(15000) });
    if (!weatherResp.ok) {
      throw new Error(`Open-Meteo retornou HTTP ${weatherResp.status}`);
    }
    const weatherJson = (await weatherResp.json()) as {
      hourly?: {
        time?: string[];
        temperature_2m?: number[];
        precipitation_probability?: number[];
        precipitation?: number[];
        wind_speed_10m?: number[];
      };
    };

    const hourly = weatherJson.hourly ?? {};
    const times = hourly.time ?? [];
    const startIdx = daysAhead * 24;
    const endIdx = Math.min(startIdx + 24, times.length);

    for (let i = startIdx; i < endIdx; i += 1) {
      const timeStr = times[i] ?? "";
      slots.push({
        time: timeStr,
        hourLabel: timeStr.slice(11, 16) || `${String(i - startIdx).padStart(2, "0")}:00`,
        temp_c: Number(hourly.temperature_2m?.[i] ?? 0),
        rain_prob: Number(hourly.precipitation_probability?.[i] ?? 0),
        rain_mm: Number(hourly.precipitation?.[i] ?? 0),
        wind_kmh: Number(hourly.wind_speed_10m?.[i] ?? 0),
      });
    }
    targetDate = times[startIdx]?.slice(0, 10) || "Hoje";
  } catch (err) {
    const message = err instanceof Error ? err.message : "Erro ao consultar Open-Meteo.";
    res.status(502).json({ error: `Falha ao obter previsão do tempo: ${message}` });
    return;
  }

  let advice = "";
  let aiWarning: string | undefined;
  try {
    const prompt = [
      `Previsão horária Open-Meteo para Mountain Bike em ${targetDate} (lat ${lat.toFixed(4)}, lon ${lon.toFixed(4)}):`,
      JSON.stringify(slots),
      "",
      "Indique em tópicos curtos:",
      "- MELHOR janela de horário recomendada (ex.: 06:00 às 08:30) e por quê",
      "- Alertas de chuva, lama em singletrack, calor extremo ou vento forte",
      "- Dica prática de hidratação, calibragem de pneus ou equipamento",
    ].join("\n");
    advice = await generateMtbAnalysis(prompt);
  } catch (err) {
    const info = extractApiError(err);
    aiWarning = info.message;
    advice = `Previsão horária carregada com sucesso, mas a recomendação da IA não pôde ser gerada agora: ${info.message}`;
  }

  res.json({ date: targetDate, lat, lon, slots, advice, ai_warning: aiWarning });
});

app.get("/api/export/app.py", (_req: Request, res: Response) => {
  res.setHeader("Content-Type", "text/x-python; charset=utf-8");
  res.setHeader("Content-Disposition", 'attachment; filename="app.py"');
  res.send(DEBIAN_APP_PY);
});

app.get("/api/export/debian-bundle", (_req: Request, res: Response) => {
  res.json({
    appPy: DEBIAN_APP_PY,
    setupGuide: DEBIAN_SETUP_GUIDE,
    systemdUnit: DEBIAN_SYSTEMD_UNIT,
  });
});

// ==========================================
// VITE MIDDLEWARE (DEV) / STATIC DIST (PROD)
// ==========================================
async function startServer() {
  const isProd = process.env.NODE_ENV === "production";
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), "dist");
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get("*", (req: Request, res: Response) => {
        if (req.path.startsWith("/api/")) {
          res.status(404).json({ error: "Rota não encontrada." });
          return;
        }
        res.sendFile(path.resolve(distDir, "index.html"));
      });
    }
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`MTB Telemetry AI server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
