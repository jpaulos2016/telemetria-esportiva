import fs from "node:fs";
import path from "node:path";
import type { Activity, ActivityStats, RiderSettings, RouteComparison } from "../src/types.ts";

interface StoreData {
  nextId: number;
  settings: RiderSettings;
  activities: Activity[];
}

const DATA_DIR = path.resolve(process.cwd(), "data");
const STORE_PATH = path.resolve(DATA_DIR, "mtb_telemetry.json");

function defaultSettings(): RiderSettings {
  const weight = Number(process.env.USER_WEIGHT_KG);
  const lat = Number(process.env.DEFAULT_LAT);
  const lon = Number(process.env.DEFAULT_LON);
  return {
    weightKg: Number.isFinite(weight) && weight > 30 && weight < 220 ? weight : 78,
    defaultLat: Number.isFinite(lat) && lat >= -90 && lat <= 90 ? lat : -22.8583,
    defaultLon: Number.isFinite(lon) && lon >= -180 && lon <= 180 ? lon : -47.22,
  };
}

function ensureStoreFile(): StoreData {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(STORE_PATH)) {
    const initial: StoreData = {
      nextId: 1,
      settings: defaultSettings(),
      activities: [],
    };
    writeStore(initial);
    return initial;
  }
  try {
    const raw = fs.readFileSync(STORE_PATH, "utf-8");
    const parsed = JSON.parse(raw) as Partial<StoreData>;
    return {
      nextId: typeof parsed.nextId === "number" && parsed.nextId >= 1 ? parsed.nextId : 1,
      settings: {
        ...defaultSettings(),
        ...(parsed.settings ?? {}),
      },
      activities: Array.isArray(parsed.activities) ? parsed.activities : [],
    };
  } catch {
    return {
      nextId: 1,
      settings: defaultSettings(),
      activities: [],
    };
  }
}

function writeStore(data: StoreData): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  const tmpPath = path.resolve(DATA_DIR, `mtb_telemetry.${process.pid}.tmp`);
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), "utf-8");
  fs.renameSync(tmpPath, STORE_PATH);
}

export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const r = 6371.0;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const p1 = toRad(lat1);
  const p2 = toRad(lat2);
  const dp = toRad(lat2 - lat1);
  const dl = toRad(lon2 - lon1);
  const a =
    Math.sin(dp / 2) ** 2 +
    Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * r * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function getSettings(): RiderSettings {
  return ensureStoreFile().settings;
}

export function updateSettings(partial: Partial<RiderSettings>): RiderSettings {
  const store = ensureStoreFile();
  const next: RiderSettings = {
    weightKg:
      typeof partial.weightKg === "number" && Number.isFinite(partial.weightKg)
        ? Math.max(35, Math.min(200, Math.round(partial.weightKg * 10) / 10))
        : store.settings.weightKg,
    defaultLat:
      typeof partial.defaultLat === "number" && Number.isFinite(partial.defaultLat)
        ? Math.max(-90, Math.min(90, partial.defaultLat))
        : store.settings.defaultLat,
    defaultLon:
      typeof partial.defaultLon === "number" && Number.isFinite(partial.defaultLon)
        ? Math.max(-180, Math.min(180, partial.defaultLon))
        : store.settings.defaultLon,
  };
  store.settings = next;
  writeStore(store);
  return next;
}

export function listActivities(): Activity[] {
  const store = ensureStoreFile();
  return [...store.activities].sort((a, b) =>
    b.activity_date.localeCompare(a.activity_date) || b.id - a.id
  );
}

export function getActivityById(id: number): Activity | undefined {
  return ensureStoreFile().activities.find((a) => a.id === id);
}

export function insertActivity(payload: Omit<Activity, "id" | "created_at">): Activity {
  const store = ensureStoreFile();
  const created: Activity = {
    ...payload,
    id: store.nextId,
    created_at: new Date().toISOString(),
  };
  store.nextId += 1;
  store.activities.push(created);
  writeStore(store);
  return created;
}

export function updateActivityReport(id: number, aiReport: string): Activity | undefined {
  const store = ensureStoreFile();
  const target = store.activities.find((a) => a.id === id);
  if (!target) return undefined;
  target.ai_report = aiReport;
  writeStore(store);
  return target;
}

export function deleteActivity(id: number): boolean {
  const store = ensureStoreFile();
  const before = store.activities.length;
  store.activities = store.activities.filter((a) => a.id !== id);
  if (store.activities.length === before) return false;
  writeStore(store);
  return true;
}

export function findSimilarRoute(
  candidate: Pick<Activity, "start_lat" | "start_lon" | "end_lat" | "end_lon" | "distance_km">,
  excludeId?: number
): RouteComparison | null {
  const acts = listActivities();
  for (const r of acts) {
    if (excludeId !== undefined && r.id === excludeId) continue;
    const dStart = haversineKm(candidate.start_lat, candidate.start_lon, r.start_lat, r.start_lon);
    const dEnd = haversineKm(candidate.end_lat, candidate.end_lon, r.end_lat, r.end_lon);
    const distDiff = Math.abs(candidate.distance_km - r.distance_km);
    if (dStart <= 0.8 && dEnd <= 0.8 && distDiff <= Math.max(1.5, r.distance_km * 0.15)) {
      return {
        previous_id: r.id,
        previous_date: r.activity_date,
        previous_filename: r.filename,
        previous_coordinates: r.coordinates,
        diff_speed_kmh: 0,
        diff_hr_avg: 0,
        diff_power_avg: 0,
        diff_cadence_avg: 0,
        diff_duration_min: 0,
        start_delta_m: Math.round(dStart * 1000),
        end_delta_m: Math.round(dEnd * 1000),
      };
    }
  }
  return null;
}

export function buildComparison(
  current: Pick<
    Activity,
    | "start_lat"
    | "start_lon"
    | "end_lat"
    | "end_lon"
    | "distance_km"
    | "avg_speed_kmh"
    | "avg_hr"
    | "avg_power"
    | "avg_cadence"
    | "duration_min"
  >,
  excludeId?: number
): RouteComparison | null {
  const acts = listActivities();
  for (const r of acts) {
    if (excludeId !== undefined && r.id === excludeId) continue;
    const dStart = haversineKm(current.start_lat, current.start_lon, r.start_lat, r.start_lon);
    const dEnd = haversineKm(current.end_lat, current.end_lon, r.end_lat, r.end_lon);
    const distDiff = Math.abs(current.distance_km - r.distance_km);
    if (dStart <= 0.8 && dEnd <= 0.8 && distDiff <= Math.max(1.5, r.distance_km * 0.15)) {
      return {
        previous_id: r.id,
        previous_date: r.activity_date,
        previous_filename: r.filename,
        previous_coordinates: r.coordinates,
        diff_speed_kmh: round1(current.avg_speed_kmh - r.avg_speed_kmh, 2),
        diff_hr_avg: current.avg_hr - r.avg_hr,
        diff_power_avg: round1(current.avg_power - r.avg_power, 1),
        diff_cadence_avg: current.avg_cadence - r.avg_cadence,
        diff_duration_min: round1(current.duration_min - r.duration_min, 1),
        start_delta_m: Math.round(dStart * 1000),
        end_delta_m: Math.round(dEnd * 1000),
      };
    }
  }
  return null;
}

export function getStats(): ActivityStats {
  const acts = listActivities();
  let totalKm = 0;
  let totalElev = 0;
  let totalCal = 0;
  let totalDur = 0;
  const byMonth: Record<string, number> = {};
  const byYear: Record<string, number> = {};

  for (const a of acts) {
    const datePart = (a.activity_date || "").slice(0, 10);
    const ym = datePart.slice(0, 7) || "Sem data";
    const year = datePart.slice(0, 4) || "----";
    const km = Number(a.distance_km || 0);
    totalKm += km;
    totalElev += Number(a.elevation_gain_m || 0);
    totalCal += Number(a.calories || 0);
    totalDur += Number(a.duration_min || 0);
    byMonth[ym] = round1((byMonth[ym] ?? 0) + km, 2);
    byYear[year] = round1((byYear[year] ?? 0) + km, 2);
  }

  const sortedMonth: Record<string, number> = {};
  for (const k of Object.keys(byMonth).sort()) sortedMonth[k] = byMonth[k];
  const sortedYear: Record<string, number> = {};
  for (const k of Object.keys(byYear).sort()) sortedYear[k] = byYear[k];

  return {
    total_activities: acts.length,
    total_km: round1(totalKm, 2),
    total_elevation_m: round1(totalElev, 0),
    total_calories: round1(totalCal, 0),
    total_duration_min: round1(totalDur, 1),
    by_month: sortedMonth,
    by_year: sortedYear,
  };
}

function round1(val: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(val * factor) / factor;
}
