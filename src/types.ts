export interface TelemetryPoint {
  km: number;
  hr: number | null;
  cadence: number | null;
  power: number | null;
  speedKmh: number | null;
  altitudeM: number | null;
}

export interface Activity {
  id: number;
  filename: string;
  activity_date: string;
  distance_km: number;
  duration_min: number;
  elevation_gain_m: number;
  calories: number;
  avg_speed_kmh: number;
  max_speed_kmh: number;
  min_hr: number;
  avg_hr: number;
  max_hr: number;
  min_cadence: number;
  avg_cadence: number;
  max_cadence: number;
  min_power: number;
  avg_power: number;
  max_power: number;
  power_is_estimated: boolean;
  relative_effort: number;
  fatigue_index: number;
  start_lat: number;
  start_lon: number;
  end_lat: number;
  end_lon: number;
  route_signature: string;
  coordinates: [number, number][];
  telemetry_series: TelemetryPoint[];
  ai_report: string;
  created_at: string;
}

export interface RouteComparison {
  previous_id: number;
  previous_date: string;
  previous_filename: string;
  previous_coordinates: [number, number][];
  diff_speed_kmh: number;
  diff_hr_avg: number;
  diff_power_avg: number;
  diff_cadence_avg: number;
  diff_duration_min: number;
  start_delta_m: number;
  end_delta_m: number;
}

export interface ActivityStats {
  total_activities: number;
  total_km: number;
  total_elevation_m: number;
  total_calories: number;
  total_duration_min: number;
  by_month: Record<string, number>;
  by_year: Record<string, number>;
}

export interface WeatherSlot {
  time: string;
  hourLabel: string;
  temp_c: number;
  rain_prob: number;
  rain_mm: number;
  wind_kmh: number;
}

export interface WeatherPlanResponse {
  date: string;
  lat: number;
  lon: number;
  slots: WeatherSlot[];
  advice: string;
}

export interface RiderSettings {
  weightKg: number;
  defaultLat: number;
  defaultLon: number;
}
