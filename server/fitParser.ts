import FitParser from "fit-file-parser";
import type { Activity, RiderSettings, TelemetryPoint } from "../src/types.ts";
import { haversineKm } from "./store.ts";

interface RawFitRecord {
  timestamp?: Date | string;
  position_lat?: number;
  position_long?: number;
  heart_rate?: number;
  cadence?: number;
  speed?: number;
  enhanced_speed?: number;
  altitude?: number;
  enhanced_altitude?: number;
  distance?: number;
  power?: number;
}

interface RawFitSession {
  total_distance?: number;
  total_timer_time?: number;
  total_elapsed_time?: number;
  total_calories?: number;
  total_ascent?: number;
  start_time?: Date | string;
  avg_speed?: number;
  max_speed?: number;
}

interface RawFitResult {
  sessions?: RawFitSession[];
  records?: RawFitRecord[];
}

function normalizeLatLon(val: number | undefined, isLat: boolean): number | null {
  if (val === undefined || val === null || !Number.isFinite(val)) return null;
  const limit = isLat ? 90 : 180;
  // fit-file-parser may already convert semicircles to degrees; handle both safely
  const deg = Math.abs(val) > limit ? val * (180 / 2 ** 31) : val;
  if (Math.abs(deg) > limit) return null;
  return Math.round(deg * 1_000_000) / 1_000_000;
}

function estimatePowerWatts(speedMs: number, gradePct: number, weightKg: number): number {
  if (!Number.isFinite(speedMs) || speedMs <= 0.3) return 0;
  const g = 9.81;
  const bikeKg = 13.0;
  const totalMass = weightKg + bikeKg;
  const crr = 0.012;
  const cda = 0.45;
  const rho = 1.225;
  const grade = Math.max(-0.2, Math.min(0.25, (gradePct || 0) / 100));
  const theta = Math.atan(grade);
  const pGrav = totalMass * g * Math.sin(theta) * speedMs;
  const pRoll = totalMass * g * crr * Math.cos(theta) * speedMs;
  const pAero = 0.5 * cda * rho * speedMs ** 3;
  return Math.max(0, pGrav + pRoll + pAero);
}

function formatDateTime(input: Date | string | undefined): string {
  const dt = input ? new Date(input) : new Date();
  if (Number.isNaN(dt.getTime())) {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")} ${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  }
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, "0");
  const d = String(dt.getDate()).padStart(2, "0");
  const hh = String(dt.getHours()).padStart(2, "0");
  const mm = String(dt.getMinutes()).padStart(2, "0");
  return `${y}-${m}-${d} ${hh}:${mm}`;
}

export async function parseFitBuffer(
  buffer: Buffer,
  filename: string,
  settings: RiderSettings
): Promise<Omit<Activity, "id" | "created_at" | "ai_report">> {
  const FitCtor = (FitParser as unknown as { default?: typeof FitParser }).default ?? FitParser;
  const parser = new FitCtor({
    force: true,
    speedUnit: "m/s",
    lengthUnit: "m",
    temperatureUnit: "celsius",
    elapsedRecordField: false,
    mode: "both",
  });

  const parsed = await new Promise<RawFitResult>((resolve, reject) => {
    parser.parse(buffer, (error: unknown, data: RawFitResult) => {
      if (error) {
        reject(new Error(typeof error === "string" ? error : "Arquivo .FIT inválido ou corrompido."));
        return;
      }
      resolve(data || {});
    });
  });

  const sessions = parsed.sessions ?? [];
  const records = parsed.records ?? [];

  if (sessions.length === 0 && records.length === 0) {
    throw new Error("O arquivo .FIT não contém sessões nem registros de telemetria.");
  }

  let totalDistM = 0;
  let totalTimerS = 0;
  let totalCalories = 0;
  let elevGain = 0;
  let activityStart: Date | string | undefined;

  for (const s of sessions) {
    if (s.total_distance && s.total_distance > totalDistM) totalDistM = Number(s.total_distance);
    if (s.total_timer_time && s.total_timer_time > 0) totalTimerS += Number(s.total_timer_time);
    else if (s.total_elapsed_time && s.total_elapsed_time > 0) totalTimerS += Number(s.total_elapsed_time);
    if (s.total_calories && s.total_calories > 0) totalCalories += Number(s.total_calories);
    if (s.total_ascent && s.total_ascent > 0) elevGain += Number(s.total_ascent);
    if (!activityStart && s.start_time) activityStart = s.start_time;
  }

  const hrs: number[] = [];
  const cads: number[] = [];
  const speedsKmh: number[] = [];
  const powers: number[] = [];
  const coords: [number, number][] = [];
  const rawSeries: TelemetryPoint[] = [];

  let hasNativePower = false;
  let lastAlt: number | null = null;
  let lastDist: number | null = null;
  let lastCoord: [number, number] | null = null;
  let prevTs: number | null = null;
  let calcElevGain = 0;
  let calcDistM = 0;
  let calcTimerS = 0;

  for (const rec of records) {
    if (!activityStart && rec.timestamp) activityStart = rec.timestamp;

    const hr = typeof rec.heart_rate === "number" && rec.heart_rate > 30 && rec.heart_rate < 240 ? Math.round(rec.heart_rate) : null;
    if (hr !== null) hrs.push(hr);

    const cad = typeof rec.cadence === "number" && rec.cadence > 0 && rec.cadence < 220 ? Math.round(rec.cadence) : null;
    if (cad !== null) cads.push(cad);

    const rawSpd = rec.enhanced_speed ?? rec.speed;
    const spdMs = typeof rawSpd === "number" && rawSpd >= 0 && rawSpd < 40 ? rawSpd : null;
    const spdKmh = spdMs !== null ? Math.round(spdMs * 3.6 * 10) / 10 : null;
    if (spdKmh !== null) speedsKmh.push(spdKmh);

    const lat = normalizeLatLon(rec.position_lat, true);
    const lon = normalizeLatLon(rec.position_long, false);
    if (lat !== null && lon !== null && !(lat === 0 && lon === 0)) {
      if (lastCoord) {
        calcDistM += haversineKm(lastCoord[0], lastCoord[1], lat, lon) * 1000;
      }
      coords.push([lat, lon]);
      lastCoord = [lat, lon];
    }

    const rawAlt = rec.enhanced_altitude ?? rec.altitude;
    const altM = typeof rawAlt === "number" && rawAlt > -500 && rawAlt < 9000 ? rawAlt : null;
    const recDist = typeof rec.distance === "number" && rec.distance >= 0 ? rec.distance : null;

    let gradePct = 0;
    if (altM !== null && lastAlt !== null) {
      const da = altM - lastAlt;
      if (da > 0.3 && da < 30) calcElevGain += da;
      const dd = recDist !== null && lastDist !== null ? recDist - lastDist : 0;
      if (dd > 1.5) {
        gradePct = (da / dd) * 100;
      }
    }
    if (altM !== null) lastAlt = altM;
    if (recDist !== null) lastDist = recDist;

    let pwrVal: number | null = null;
    if (typeof rec.power === "number" && rec.power >= 0 && rec.power < 2500) {
      hasNativePower = true;
      pwrVal = rec.power;
      powers.push(pwrVal);
    } else if (spdMs !== null) {
      pwrVal = estimatePowerWatts(spdMs, gradePct, settings.weightKg);
      powers.push(pwrVal);
    }

    if (rec.timestamp) {
      const tsMs = new Date(rec.timestamp).getTime();
      if (!Number.isNaN(tsMs)) {
        if (prevTs !== null) {
          const dt = (tsMs - prevTs) / 1000;
          if (dt > 0 && dt < 60) calcTimerS += dt;
        }
        prevTs = tsMs;
      }
    }

    rawSeries.push({
      km: Math.round(((recDist ?? calcDistM) / 1000) * 100) / 100,
      hr,
      cadence: cad,
      power: pwrVal !== null ? Math.round(pwrVal) : null,
      speedKmh: spdKmh,
      altitudeM: altM !== null ? Math.round(altM) : null,
    });
  }

  if (totalDistM <= 0) totalDistM = lastDist && lastDist > 0 ? lastDist : calcDistM;
  if (totalTimerS <= 0) totalTimerS = calcTimerS;
  if (elevGain <= 0) elevGain = calcElevGain;

  const distanceKm = Math.round((totalDistM / 1000) * 100) / 100;
  const durationMin = totalTimerS > 0 ? Math.round((totalTimerS / 60) * 10) / 10 : 1;

  const minHr = hrs.length ? Math.min(...hrs) : 0;
  const avgHr = hrs.length ? Math.round(hrs.reduce((a, b) => a + b, 0) / hrs.length) : 0;
  const maxHr = hrs.length ? Math.max(...hrs) : 0;

  if (totalCalories <= 0 && avgHr > 0) {
    totalCalories = Math.round(durationMin * (0.12 * avgHr + 1.5));
  }

  const minCad = cads.length ? Math.min(...cads) : 0;
  const avgCad = cads.length ? Math.round(cads.reduce((a, b) => a + b, 0) / cads.length) : 0;
  const maxCad = cads.length ? Math.max(...cads) : 0;

  const minPwr = powers.length ? Math.round(Math.min(...powers) * 10) / 10 : 0;
  const avgPwr = powers.length ? Math.round((powers.reduce((a, b) => a + b, 0) / powers.length) * 10) / 10 : 0;
  const maxPwr = powers.length ? Math.round(Math.max(...powers) * 10) / 10 : 0;

  const avgSpeedKmh = durationMin > 0 ? Math.round((distanceKm / (durationMin / 60)) * 10) / 10 : 0;
  const maxSpeedKmh = speedsKmh.length ? Math.round(Math.max(...speedsKmh) * 10) / 10 : avgSpeedKmh;

  const hrRatio = avgHr > 0 ? avgHr / 180.0 : 0.65;
  const relativeEffort = Math.round(durationMin * hrRatio * Math.exp(1.2 * hrRatio) * 10) / 10;
  const fatigueIndex = Math.round(Math.min(100, relativeEffort * 0.45 + elevGain * 0.03) * 10) / 10;

  // Downsample coordinates to max 600 points for crisp map rendering
  let coordsSlim: [number, number][] = coords;
  if (coords.length > 600) {
    const step = Math.max(1, Math.floor(coords.length / 600));
    coordsSlim = coords.filter((_, idx) => idx % step === 0);
    const last = coords[coords.length - 1];
    const slimLast = coordsSlim[coordsSlim.length - 1];
    if (last && slimLast && (last[0] !== slimLast[0] || last[1] !== slimLast[1])) {
      coordsSlim.push(last);
    }
  }

  // Downsample telemetry series to max 140 points for responsive Recharts rendering
  let seriesSlim: TelemetryPoint[] = rawSeries;
  if (rawSeries.length > 140) {
    const step = Math.max(1, Math.floor(rawSeries.length / 140));
    seriesSlim = rawSeries.filter((_, idx) => idx % step === 0);
  }

  const startCoord = coordsSlim[0] ?? [settings.defaultLat, settings.defaultLon];
  const endCoord = coordsSlim[coordsSlim.length - 1] ?? [settings.defaultLat, settings.defaultLon];
  const routeSig = `${startCoord[0].toFixed(2)}_${startCoord[1].toFixed(2)}_${endCoord[0].toFixed(2)}_${endCoord[1].toFixed(2)}_${Math.round(distanceKm / 2) * 2}`;

  return {
    filename,
    activity_date: formatDateTime(activityStart),
    distance_km: distanceKm,
    duration_min: durationMin,
    elevation_gain_m: Math.round(elevGain * 10) / 10,
    calories: Math.round(totalCalories),
    avg_speed_kmh: avgSpeedKmh,
    max_speed_kmh: maxSpeedKmh,
    min_hr: minHr,
    avg_hr: avgHr,
    max_hr: maxHr,
    min_cadence: minCad,
    avg_cadence: avgCad,
    max_cadence: maxCad,
    min_power: minPwr,
    avg_power: avgPwr,
    max_power: maxPwr,
    power_is_estimated: !hasNativePower,
    relative_effort: relativeEffort,
    fatigue_index: fatigueIndex,
    start_lat: startCoord[0],
    start_lon: startCoord[1],
    end_lat: endCoord[0],
    end_lon: endCoord[1],
    route_signature: routeSig,
    coordinates: coordsSlim,
    telemetry_series: seriesSlim,
  };
}
