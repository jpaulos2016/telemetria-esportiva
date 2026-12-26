// Clean, bug-fixed single-file Python app.py for Debian 13 (Trixie) on port 3005.
// Fixes all markdown-mangled URLs from the original draft, adds route deletion,
// improved Google Maps terrain/roadmap selector, and safe HTML rendering.

export const DEBIAN_APP_PY = `import json
import math
import os
import sqlite3
import tempfile
from datetime import datetime
from typing import Optional

import httpx
from fastapi import FastAPI, File, HTTPException, Query, UploadFile
from fastapi.responses import HTMLResponse
from fitparse import FitFile
from pydantic import BaseModel

try:
    from google import genai
    HAS_GENAI = True
except ImportError:
    HAS_GENAI = False

# ==========================================
# CONFIGURAÇÕES GERAIS (Variáveis de ambiente / .env)
# ==========================================
DB_PATH = os.getenv("DB_PATH", "mtb_telemetry.db")
GEMINI_API_KEY = os.getenv("GEMINI_API_KEY", "")
GEMINI_MODEL = os.getenv("GEMINI_MODEL", "gemini-2.5-flash")
OLLAMA_URL = os.getenv("OLLAMA_URL", "http://localhost:11434/api/generate")
OLLAMA_MODEL = os.getenv("OLLAMA_MODEL", "gemma:latest")
GOOGLE_MAPS_API_KEY = os.getenv("GOOGLE_MAPS_API_KEY", "")
USER_WEIGHT_KG = float(os.getenv("USER_WEIGHT_KG", "78"))
DEFAULT_LAT = float(os.getenv("DEFAULT_LAT", "-22.8583"))
DEFAULT_LON = float(os.getenv("DEFAULT_LON", "-47.2200"))

app = FastAPI(title="MTB Telemetry AI Dashboard")


# ==========================================
# BANCO DE DADOS (SQLite)
# ==========================================
def get_conn():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


def init_db():
    conn = get_conn()
    conn.execute("""
        CREATE TABLE IF NOT EXISTS activities (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            filename TEXT,
            activity_date TEXT,
            distance_km REAL,
            duration_min REAL,
            elevation_gain_m REAL,
            calories REAL,
            avg_speed_kmh REAL,
            max_speed_kmh REAL,
            min_hr INTEGER,
            avg_hr INTEGER,
            max_hr INTEGER,
            min_cadence INTEGER,
            avg_cadence INTEGER,
            max_cadence INTEGER,
            min_power REAL,
            avg_power REAL,
            max_power REAL,
            relative_effort REAL,
            fatigue_index REAL,
            start_lat REAL,
            start_lon REAL,
            end_lat REAL,
            end_lon REAL,
            route_signature TEXT,
            coordinates_json TEXT,
            ai_report TEXT,
            created_at TEXT
        )
    """)
    conn.commit()
    conn.close()


init_db()


# ==========================================
# TELEMETRIA E .FIT
# ==========================================
def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6371.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.atan2(math.sqrt(a), math.sqrt(1 - a))


def semicircles_to_deg(val):
    if val is None:
        return None
    return val * (180.0 / 2**31)


def estimate_power_watts(speed_ms: float, grade_pct: float, weight_kg: float = USER_WEIGHT_KG) -> float:
    if speed_ms is None or speed_ms <= 0.3:
        return 0.0
    g = 9.81
    total_mass = weight_kg + 13.0
    crr = 0.012
    cda = 0.45
    rho = 1.225
    grade = max(-0.20, min(0.25, (grade_pct or 0.0) / 100.0))
    p_grav = total_mass * g * math.sin(math.atan(grade)) * speed_ms
    p_roll = total_mass * g * crr * math.cos(math.atan(grade)) * speed_ms
    p_aero = 0.5 * cda * rho * (speed_ms ** 3)
    return max(0.0, p_grav + p_roll + p_aero)


def parse_fit_file(file_path: str, filename: str) -> dict:
    fitfile = FitFile(file_path)

    hrs, cads, speeds, powers, coords = [], [], [], [], []
    last_alt = None
    last_dist = None
    elev_gain = 0.0
    total_dist_m = 0.0
    total_timer_s = 0.0
    total_calories = 0.0
    activity_dt = None

    for msg in fitfile.get_messages("session"):
        for d in msg:
            if d.name == "total_distance" and d.value:
                total_dist_m = float(d.value)
            elif d.name == "total_timer_time" and d.value:
                total_timer_s = float(d.value)
            elif d.name == "total_calories" and d.value:
                total_calories = float(d.value)
            elif d.name == "total_ascent" and d.value:
                elev_gain = float(d.value)
            elif d.name == "start_time" and d.value:
                activity_dt = d.value

    prev_ts = None
    calc_elev_gain = 0.0
    for msg in fitfile.get_messages("record"):
        vals = {d.name: d.value for d in msg}
        ts = vals.get("timestamp")
        if activity_dt is None and ts:
            activity_dt = ts

        hr = vals.get("heart_rate")
        if hr and 30 < hr < 240:
            hrs.append(int(hr))

        cad = vals.get("cadence")
        if cad is not None and 0 < cad < 220:
            cads.append(int(cad))

        spd = vals.get("speed") if vals.get("speed") is not None else vals.get("enhanced_speed")
        if spd is not None:
            speeds.append(float(spd) * 3.6)

        alt = vals.get("altitude") if vals.get("altitude") is not None else vals.get("enhanced_altitude")
        dist = vals.get("distance")

        grade_pct = 0.0
        if alt is not None and dist is not None and last_alt is not None and last_dist is not None:
            dd = float(dist) - float(last_dist)
            da = float(alt) - float(last_alt)
            if 0.3 < da < 30:
                calc_elev_gain += da
            if dd > 1.5:
                grade_pct = (da / dd) * 100.0
        if alt is not None:
            last_alt = float(alt)
        if dist is not None:
            last_dist = float(dist)

        pwr = vals.get("power")
        if pwr is not None and pwr >= 0:
            powers.append(float(pwr))
        elif spd is not None:
            powers.append(estimate_power_watts(float(spd), grade_pct))

        lat = semicircles_to_deg(vals.get("position_lat"))
        lon = semicircles_to_deg(vals.get("position_long"))
        if lat is not None and lon is not None and not (lat == 0 and lon == 0):
            coords.append([round(lat, 6), round(lon, 6)])

        if prev_ts and ts and total_timer_s == 0:
            dt = (ts - prev_ts).total_seconds()
            if 0 < dt < 60:
                total_timer_s += dt
        prev_ts = ts

    if elev_gain == 0.0:
        elev_gain = calc_elev_gain
    if total_dist_m == 0.0 and last_dist:
        total_dist_m = float(last_dist)

    distance_km = round(total_dist_m / 1000.0, 2)
    duration_min = round(total_timer_s / 60.0, 1) if total_timer_s > 0 else 1.0
    if total_calories == 0.0 and hrs:
        avg_h = sum(hrs) / len(hrs)
        total_calories = round(duration_min * (0.12 * avg_h + 1.5), 0)

    if len(coords) > 600:
        step = max(1, len(coords) // 600)
        coords_slim = coords[::step]
        if coords[-1] != coords_slim[-1]:
            coords_slim.append(coords[-1])
    else:
        coords_slim = coords

    min_hr, avg_hr, max_hr = (min(hrs), round(sum(hrs) / len(hrs)), max(hrs)) if hrs else (0, 0, 0)
    min_cad, avg_cad, max_cad = (min(cads), round(sum(cads) / len(cads)), max(cads)) if cads else (0, 0, 0)
    min_pwr, avg_pwr, max_pwr = (
        (round(min(powers), 1), round(sum(powers) / len(powers), 1), round(max(powers), 1))
        if powers else (0.0, 0.0, 0.0)
    )
    avg_spd = round((distance_km / (duration_min / 60.0)), 1) if duration_min > 0 else 0.0
    max_spd = round(max(speeds), 1) if speeds else avg_spd

    hr_ratio = (avg_hr / 180.0) if avg_hr else 0.65
    relative_effort = round(duration_min * hr_ratio * math.exp(1.2 * hr_ratio), 1)
    fatigue_index = round(min(100.0, relative_effort * 0.45 + (elev_gain * 0.03)), 1)

    start_lat, start_lon = coords_slim[0] if coords_slim else (DEFAULT_LAT, DEFAULT_LON)
    end_lat, end_lon = coords_slim[-1] if coords_slim else (DEFAULT_LAT, DEFAULT_LON)
    route_sig = f"{round(start_lat, 2)}_{round(start_lon, 2)}_{round(end_lat, 2)}_{round(end_lon, 2)}_{round(distance_km / 2) * 2}"
    date_str = activity_dt.strftime("%Y-%m-%d %H:%M") if activity_dt else datetime.now().strftime("%Y-%m-%d %H:%M")

    return {
        "filename": os.path.basename(filename),
        "activity_date": date_str,
        "distance_km": distance_km,
        "duration_min": duration_min,
        "elevation_gain_m": round(elev_gain, 1),
        "calories": round(total_calories, 0),
        "avg_speed_kmh": avg_spd,
        "max_speed_kmh": max_spd,
        "min_hr": min_hr,
        "avg_hr": avg_hr,
        "max_hr": max_hr,
        "min_cadence": min_cad,
        "avg_cadence": avg_cad,
        "max_cadence": max_cad,
        "min_power": min_pwr,
        "avg_power": avg_pwr,
        "max_power": max_pwr,
        "relative_effort": relative_effort,
        "fatigue_index": fatigue_index,
        "start_lat": start_lat,
        "start_lon": start_lon,
        "end_lat": end_lat,
        "end_lon": end_lon,
        "route_signature": route_sig,
        "coordinates": coords_slim,
    }


def find_similar_route(data: dict, exclude_id: Optional[int] = None) -> Optional[dict]:
    conn = get_conn()
    rows = conn.execute("SELECT * FROM activities ORDER BY activity_date DESC").fetchall()
    conn.close()
    for r in rows:
        if exclude_id is not None and r["id"] == exclude_id:
            continue
        d_start = haversine_km(data["start_lat"], data["start_lon"], r["start_lat"], r["start_lon"])
        d_end = haversine_km(data["end_lat"], data["end_lon"], r["end_lat"], r["end_lon"])
        dist_diff = abs(data["distance_km"] - r["distance_km"])
        if d_start <= 0.8 and d_end <= 0.8 and dist_diff <= max(1.5, r["distance_km"] * 0.15):
            return dict(r)
    return None


# ==========================================
# MOTOR DE IA (GEMINI API + FALLBACK OLLAMA)
# ==========================================
async def call_ai(prompt: str, system_inst: str = "") -> str:
    sys_msg = system_inst or (
        "Você é um treinador e fisiologista especialista em Mountain Bike (MTB). "
        "Responda em português do Brasil, de forma objetiva, técnica e motivadora. "
        "Sempre cite mínima, média e máxima quando disponíveis, zonas de FC, cadência, esforço relativo "
        "e emita alertas de fadiga ou saúde quando necessário."
    )

    if GEMINI_API_KEY and HAS_GENAI:
        try:
            client = genai.Client(api_key=GEMINI_API_KEY)
            resp = client.models.generate_content(
                model=GEMINI_MODEL,
                contents=f"{sys_msg}\\n\\n{prompt}",
            )
            if resp and resp.text:
                return resp.text
        except Exception as e:
            print(f"[Gemini API aviso]: {e}")

    try:
        async with httpx.AsyncClient(timeout=30.0) as client:
            r = await client.post(OLLAMA_URL, json={
                "model": OLLAMA_MODEL,
                "prompt": f"{sys_msg}\\n\\n{prompt}",
                "stream": False,
            })
            if r.status_code == 200:
                return r.json().get("response", "Sem resposta do Ollama.")
    except Exception:
        pass

    return (
        "IA em modo offline (configure GEMINI_API_KEY ou inicie o Ollama local para análises automáticas). "
        "Dica rápida: acompanhe a frequência cardíaca máxima e priorize recuperação se o índice de fadiga ultrapassar 65/100."
    )


# ==========================================
# ROTAS DA API
# ==========================================
@app.get("/", response_class=HTMLResponse)
def index():
    page = HTML_PAGE.replace("__GMAPS_KEY__", GOOGLE_MAPS_API_KEY)
    page = page.replace("__DEFAULT_LAT__", str(DEFAULT_LAT))
    page = page.replace("__DEFAULT_LON__", str(DEFAULT_LON))
    return page


@app.post("/api/upload")
async def upload_fit(file: UploadFile = File(...)):
    if not file.filename or not file.filename.lower().endswith(".fit"):
        raise HTTPException(status_code=400, detail="Envie um arquivo com extensão .fit")

    with tempfile.NamedTemporaryFile(delete=False, suffix=".fit") as tmp:
        tmp.write(await file.read())
        tmp_path = tmp.name

    try:
        data = parse_fit_file(tmp_path, file.filename)
    finally:
        if os.path.exists(tmp_path):
            os.remove(tmp_path)

    prev_route = find_similar_route(data)
    comparison = None
    if prev_route:
        comparison = {
            "previous_id": prev_route["id"],
            "previous_date": prev_route["activity_date"],
            "diff_speed_kmh": round(data["avg_speed_kmh"] - prev_route["avg_speed_kmh"], 2),
            "diff_hr_avg": data["avg_hr"] - prev_route["avg_hr"],
            "diff_power_avg": round(data["avg_power"] - prev_route["avg_power"], 1),
            "diff_cadence_avg": data["avg_cadence"] - prev_route["avg_cadence"],
            "diff_duration_min": round(data["duration_min"] - prev_route["duration_min"], 1),
        }

    prompt = (
        f"Analise este pedal de Mountain Bike:\\n"
        f"- Arquivo: {data['filename']} | Data: {data['activity_date']}\\n"
        f"- Distância: {data['distance_km']} km | Duração: {data['duration_min']} min | Elevação: {data['elevation_gain_m']} m\\n"
        f"- Velocidade média/máx: {data['avg_speed_kmh']} / {data['max_speed_kmh']} km/h\\n"
        f"- Frequência Cardíaca (min/méd/máx): {data['min_hr']} / {data['avg_hr']} / {data['max_hr']} bpm\\n"
        f"- Cadência (min/méd/máx): {data['min_cadence']} / {data['avg_cadence']} / {data['max_cadence']} rpm\\n"
        f"- Potência estimada (min/méd/máx): {data['min_power']} / {data['avg_power']} / {data['max_power']} W\\n"
        f"- Calorias: {data['calories']} kcal | Esforço Relativo: {data['relative_effort']} | Índice de Fadiga: {data['fatigue_index']}/100\\n"
    )
    if comparison:
        prompt += f"\\nComparação com rota anterior ({comparison['previous_date']}): {json.dumps(comparison, ensure_ascii=False)}\\n"
    prompt += "\\nGere um parecer técnico em tópicos curtos: Desempenho, Zonas/Fadiga, Evolução (se houver) e Alertas."

    ai_report = await call_ai(prompt)

    conn = get_conn()
    cur = conn.execute("""
        INSERT INTO activities (
            filename, activity_date, distance_km, duration_min, elevation_gain_m, calories,
            avg_speed_kmh, max_speed_kmh, min_hr, avg_hr, max_hr,
            min_cadence, avg_cadence, max_cadence, min_power, avg_power, max_power,
            relative_effort, fatigue_index, start_lat, start_lon, end_lat, end_lon,
            route_signature, coordinates_json, ai_report, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, (
        data["filename"], data["activity_date"], data["distance_km"], data["duration_min"],
        data["elevation_gain_m"], data["calories"], data["avg_speed_kmh"], data["max_speed_kmh"],
        data["min_hr"], data["avg_hr"], data["max_hr"], data["min_cadence"], data["avg_cadence"],
        data["max_cadence"], data["min_power"], data["avg_power"], data["max_power"],
        data["relative_effort"], data["fatigue_index"], data["start_lat"], data["start_lon"],
        data["end_lat"], data["end_lon"], data["route_signature"],
        json.dumps(data["coordinates"]), ai_report, datetime.now().isoformat()
    ))
    new_id = cur.lastrowid
    conn.commit()
    conn.close()

    return {"id": new_id, "activity": data, "comparison": comparison, "ai_report": ai_report}


@app.get("/api/activities")
def list_activities():
    conn = get_conn()
    rows = conn.execute("SELECT * FROM activities ORDER BY activity_date DESC").fetchall()
    conn.close()
    result = []
    for r in rows:
        item = dict(r)
        item["coordinates"] = json.loads(item["coordinates_json"] or "[]")
        item.pop("coordinates_json", None)
        result.append(item)
    return result


@app.delete("/api/activities/{activity_id}")
def delete_activity(activity_id: int):
    conn = get_conn()
    cur = conn.execute("DELETE FROM activities WHERE id = ?", (activity_id,))
    conn.commit()
    conn.close()
    if cur.rowcount == 0:
        raise HTTPException(status_code=404, detail="Atividade não encontrada")
    return {"deleted": True, "id": activity_id}


@app.get("/api/activities/{activity_id}/export")
def export_activity(activity_id: int, fmt: str = Query("md", pattern="^(md|json)$")):
    conn = get_conn()
    row = conn.execute("SELECT * FROM activities WHERE id = ?", (activity_id,)).fetchone()
    conn.close()
    if not row:
        raise HTTPException(status_code=404, detail="Atividade não encontrada")
    item = dict(row)
    item["coordinates"] = json.loads(item["coordinates_json"] or "[]")
    item.pop("coordinates_json", None)

    if fmt == "json":
        return HTMLResponse(
            content=json.dumps(item, ensure_ascii=False, indent=2),
            media_type="application/json; charset=utf-8",
            headers={"Content-Disposition": f'attachment; filename="telemetria_{activity_id}.json"'},
        )

    md = (
        f"# Relatório de Telemetria MTB — {item['activity_date']}\\n\\n"
        f"- **Arquivo:** {item['filename']}\\n"
        f"- **Distância:** {item['distance_km']} km | **Duração:** {item['duration_min']} min | **Elevação:** {item['elevation_gain_m']} m\\n"
        f"- **Velocidade (méd / máx):** {item['avg_speed_kmh']} / {item['max_speed_kmh']} km/h\\n"
        f"- **FC (mín / méd / máx):** {item['min_hr']} / {item['avg_hr']} / {item['max_hr']} bpm\\n"
        f"- **Cadência (mín / méd / máx):** {item['min_cadence']} / {item['avg_cadence']} / {item['max_cadence']} rpm\\n"
        f"- **Potência estimada (mín / méd / máx):** {item['min_power']} / {item['avg_power']} / {item['max_power']} W\\n"
        f"- **Calorias:** {item['calories']} kcal | **Esforço:** {item['relative_effort']} | **Fadiga:** {item['fatigue_index']}/100\\n\\n"
        f"## Parecer Técnico da IA\\n\\n{item['ai_report'] or 'Sem parecer disponível.'}\\n"
    )
    return HTMLResponse(
        content=md,
        media_type="text/markdown; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="relatorio_{activity_id}.md"'},
    )


@app.get("/api/stats")
def get_stats():
    conn = get_conn()
    rows = conn.execute("SELECT activity_date, distance_km, elevation_gain_m, calories, relative_effort FROM activities").fetchall()
    conn.close()

    total_km = 0.0
    by_month = {}
    by_year = {}
    for r in rows:
        d = (r["activity_date"] or "")[:10]
        ym = d[:7]
        y = d[:4]
        km = float(r["distance_km"] or 0.0)
        total_km += km
        by_month[ym] = round(by_month.get(ym, 0.0) + km, 2)
        by_year[y] = round(by_year.get(y, 0.0) + km, 2)

    return {
        "total_activities": len(rows),
        "total_km": round(total_km, 2),
        "by_month": dict(sorted(by_month.items())),
        "by_year": dict(sorted(by_year.items())),
    }


class ChatRequest(BaseModel):
    question: str


@app.post("/api/ai/chat")
async def ai_chat(req: ChatRequest):
    conn = get_conn()
    rows = conn.execute("""
        SELECT activity_date, distance_km, duration_min, elevation_gain_m,
               avg_speed_kmh, min_hr, avg_hr, max_hr, avg_cadence, avg_power,
               relative_effort, fatigue_index
        FROM activities ORDER BY activity_date DESC LIMIT 20
    """).fetchall()
    conn.close()

    history = [dict(r) for r in rows]
    prompt = (
        f"Histórico recente do ciclista (até 20 pedais):\\n{json.dumps(history, ensure_ascii=False)}\\n\\n"
        f"Pergunta do usuário: {req.question}\\n"
        f"Responda baseando-se nos dados reais acima."
    )
    answer = await call_ai(prompt)
    return {"answer": answer}


@app.get("/api/weather/plan")
async def weather_plan(days_ahead: int = Query(0, ge=0, le=6)):
    url = (
        f"https://api.open-meteo.com/v1/forecast"
        f"?latitude={DEFAULT_LAT}&longitude={DEFAULT_LON}"
        f"&hourly=temperature_2m,precipitation_probability,precipitation,wind_speed_10m"
        f"&timezone=America%2FSao_Paulo&forecast_days=7"
    )
    async with httpx.AsyncClient(timeout=15.0) as client:
        resp = await client.get(url)
        resp.raise_for_status()
        weather = resp.json()

    hourly = weather.get("hourly", {})
    times = hourly.get("time", [])
    start_idx = days_ahead * 24
    end_idx = start_idx + 24

    slots = []
    for i in range(start_idx, min(end_idx, len(times))):
        slots.append({
            "time": times[i],
            "temp_c": hourly["temperature_2m"][i],
            "rain_prob": hourly["precipitation_probability"][i],
            "rain_mm": hourly["precipitation"][i],
            "wind_kmh": hourly["wind_speed_10m"][i],
        })

    target_date = times[start_idx][:10] if start_idx < len(times) else "Hoje"
    prompt = (
        f"Previsão horária para Mountain Bike em {target_date}:\\n{json.dumps(slots, ensure_ascii=False)}\\n\\n"
        f"Indique a MELHOR janela de horário (ex: 06:00 às 08:30) para pedalar MTB, "
        f"considerando temperatura, risco de chuva/lama e vento. Dê um alerta direto se houver mau tempo."
    )
    advice = await call_ai(prompt)
    return {"date": target_date, "slots": slots, "advice": advice}


# ==========================================
# FRONTEND EMBUTIDO (DARK MODE + TAILWIND + CHART.JS)
# ==========================================
HTML_PAGE = """<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>MTB Telemetry AI Dashboard</title>
  <script src="https://cdn.tailwindcss.com"></script>
  <script src="https://cdn.jsdelivr.net/npm/chart.js"></script>
  <link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" />
  <script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
  <style>
    body {
      background: linear-gradient(rgba(7,9,13,0.88), rgba(7,9,13,0.95)),
                  radial-gradient(circle at 20% 20%, rgba(16,185,129,0.12), transparent 45%),
                  radial-gradient(circle at 80% 10%, rgba(245,158,11,0.08), transparent 40%),
                  #07090d;
      color: #f3f4f6;
      font-family: system-ui, -apple-system, sans-serif;
    }
    .panel {
      background: rgba(14, 19, 27, 0.86);
      backdrop-filter: blur(12px);
      border: 1px solid rgba(255,255,255,0.08);
    }
    #map { height: 400px; border-radius: 12px; }
  </style>
</head>
<body class="min-h-screen p-4 md:p-6">
  <div class="max-w-7xl mx-auto space-y-5">
    <header class="panel rounded-xl p-4 flex flex-wrap items-center justify-between gap-4">
      <h1 class="text-xl font-bold text-emerald-400">MTB Telemetry AI</h1>
      <div class="flex flex-wrap gap-3">
        <label class="cursor-pointer bg-emerald-500 hover:bg-emerald-400 text-gray-950 font-semibold px-4 py-2 rounded-lg text-sm transition">
          Upload .FIT
          <input type="file" id="fitInput" accept=".fit" class="hidden" onchange="uploadFit()" />
        </label>
        <button onclick="openWeatherModal()" class="bg-amber-500 hover:bg-amber-400 text-gray-950 font-semibold px-4 py-2 rounded-lg text-sm transition">
          Nova Atividade (Clima)
        </button>
      </div>
    </header>

    <section class="grid grid-cols-2 md:grid-cols-6 gap-3">
      <div class="panel rounded-xl p-3"><div class="text-xs text-slate-400">Distância Total</div><div id="kpiKm" class="text-xl font-bold text-emerald-400 font-mono">0 km</div></div>
      <div class="panel rounded-xl p-3"><div class="text-xs text-slate-400">FC (Mín / Méd / Máx)</div><div id="kpiHr" class="text-sm font-bold mt-1 font-mono">-- / -- / --</div></div>
      <div class="panel rounded-xl p-3"><div class="text-xs text-slate-400">Cadência (Mín / Méd / Máx)</div><div id="kpiCad" class="text-sm font-bold mt-1 font-mono">-- / -- / --</div></div>
      <div class="panel rounded-xl p-3"><div class="text-xs text-slate-400">Potência Est. (W)</div><div id="kpiPwr" class="text-sm font-bold mt-1 font-mono">-- / -- / --</div></div>
      <div class="panel rounded-xl p-3"><div class="text-xs text-slate-400">Calorias</div><div id="kpiCal" class="text-xl font-bold text-amber-400 font-mono">0 kcal</div></div>
      <div class="panel rounded-xl p-3"><div class="text-xs text-slate-400">Esforço / Fadiga</div><div id="kpiFat" class="text-xl font-bold text-rose-400 font-mono">0 / 100</div></div>
    </section>

    <section class="grid grid-cols-1 lg:grid-cols-3 gap-5">
      <div class="panel rounded-xl p-4 lg:col-span-2 space-y-3">
        <div class="flex flex-wrap justify-between items-center gap-2">
          <h2 class="font-semibold">Mapa da Rota</h2>
          <div class="flex items-center gap-2">
            <span id="routeBadge" class="text-xs text-slate-400">Selecione ou envie um arquivo .fit</span>
            <button onclick="setMapType('roadmap')" class="text-xs px-2.5 py-1 rounded bg-white/10 hover:bg-white/20">Mapa</button>
            <button onclick="setMapType('terrain')" class="text-xs px-2.5 py-1 rounded bg-white/10 hover:bg-white/20">Relevo</button>
          </div>
        </div>
        <div id="map"></div>
        <div id="comparisonBox" class="hidden bg-emerald-950/50 border border-emerald-500/30 rounded-lg p-3 text-xs"></div>
      </div>

      <div class="panel rounded-xl p-4 flex flex-col justify-between space-y-3">
        <div>
          <div class="flex items-center justify-between gap-2 mb-2">
            <h2 class="font-semibold text-emerald-400">Relatório Inteligente da IA</h2>
            <div class="flex items-center gap-1.5">
              <button onclick="exportCurrent('md')" class="text-[11px] px-2.5 py-1 rounded bg-emerald-500/20 text-emerald-300 hover:bg-emerald-500/30">Exportar .md</button>
              <button onclick="exportCurrent('json')" class="text-[11px] px-2.5 py-1 rounded bg-white/10 text-slate-200 hover:bg-white/20">.json</button>
            </div>
          </div>
          <div id="aiReport" class="text-xs text-slate-200 whitespace-pre-wrap max-h-64 overflow-y-auto bg-black/30 rounded-lg p-3">
            Envie um arquivo .fit para gerar o parecer técnico completo com alertas de fadiga e desempenho.
          </div>
        </div>
        <div class="space-y-2 border-t border-white/10 pt-3">
          <h3 class="text-xs font-semibold text-slate-300">Consultar IA sobre seus dados</h3>
          <div class="flex gap-2">
            <input id="chatInput" type="text" placeholder="Ex: Estou pronto para pedalar forte amanhã?" class="flex-1 bg-black/40 border border-white/10 rounded-lg px-3 py-2 text-xs focus:outline-none focus:border-emerald-400" />
            <button onclick="askAI()" class="bg-emerald-500 hover:bg-emerald-400 text-gray-950 font-semibold px-3 py-2 rounded-lg text-xs">Enviar</button>
          </div>
          <div id="chatAnswer" class="text-xs text-slate-300 whitespace-pre-wrap max-h-40 overflow-y-auto"></div>
        </div>
      </div>
    </section>

    <section class="grid grid-cols-1 lg:grid-cols-2 gap-5">
      <div class="panel rounded-xl p-4">
        <h2 class="font-semibold mb-3">Quilometragem Acumulada (Mês a Mês / Ano a Ano)</h2>
        <canvas id="kmChart" height="140"></canvas>
        <div id="yearTotals" class="mt-3 flex flex-wrap gap-3 text-xs font-mono"></div>
      </div>
      <div class="panel rounded-xl p-4">
        <h2 class="font-semibold mb-3">Atividades Armazenadas</h2>
        <div id="actList" class="space-y-2 max-h-64 overflow-y-auto text-xs"></div>
      </div>
    </section>
  </div>

  <div id="weatherModal" class="hidden fixed inset-0 bg-black/75 flex items-center justify-center p-4 z-50">
    <div class="panel rounded-xl max-w-2xl w-full p-5 space-y-4">
      <div class="flex justify-between items-center">
        <h2 class="text-lg font-bold text-amber-400">Nova Atividade (Clima MTB)</h2>
        <button onclick="document.getElementById('weatherModal').classList.add('hidden')" class="text-slate-400 hover:text-white px-2">Fechar</button>
      </div>
      <div class="flex flex-wrap gap-2" id="dayButtons"></div>
      <div id="weatherAdvice" class="bg-black/40 rounded-lg p-3 text-xs whitespace-pre-wrap max-h-72 overflow-y-auto text-slate-200">
        Selecione um dia acima para a IA analisar temperatura, chuva e vento e indicar a melhor janela.
      </div>
    </div>
  </div>

  <script>
    const GMAPS_KEY = "__GMAPS_KEY__";
    const DEFAULT_LAT = Number("__DEFAULT_LAT__") || -22.8583;
    const DEFAULT_LON = Number("__DEFAULT_LON__") || -47.2200;
    let gMap = null, gPoly = null, lMap = null, lPoly = null, kmChart = null;
    let activities = [];
    let currentActivityId = null;

    function initMap() {
      if (GMAPS_KEY && GMAPS_KEY.length > 5 && !GMAPS_KEY.startsWith("__")) {
        const s = document.createElement('script');
        s.src = 'https://maps.googleapis.com/maps/api/js?key=' + encodeURIComponent(GMAPS_KEY);
        s.onload = () => {
          gMap = new google.maps.Map(document.getElementById('map'), {
            center: { lat: DEFAULT_LAT, lng: DEFAULT_LON },
            zoom: 12,
            mapTypeId: 'terrain'
          });
        };
        document.head.appendChild(s);
      } else {
        lMap = L.map('map').setView([DEFAULT_LAT, DEFAULT_LON], 12);
        L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
          attribution: '© OpenStreetMap'
        }).addTo(lMap);
      }
    }

    function setMapType(type) {
      if (gMap) gMap.setMapTypeId(type);
    }

    function drawRoute(coords) {
      if (!coords || coords.length === 0) return;
      if (gMap) {
        if (gPoly) gPoly.setMap(null);
        const path = coords.map(c => ({ lat: c[0], lng: c[1] }));
        gPoly = new google.maps.Polyline({ path, strokeColor: '#10b981', strokeWeight: 4, map: gMap });
        const bounds = new google.maps.LatLngBounds();
        path.forEach(p => bounds.extend(p));
        gMap.fitBounds(bounds);
      } else if (lMap) {
        if (lPoly) lMap.removeLayer(lPoly);
        lPoly = L.polyline(coords, { color: '#10b981', weight: 4 }).addTo(lMap);
        lMap.fitBounds(lPoly.getBounds());
      }
    }

    function selectActivity(a, comparison = null) {
      currentActivityId = a.id || null;
      document.getElementById('kpiHr').textContent = a.min_hr + ' / ' + a.avg_hr + ' / ' + a.max_hr + ' bpm';
      document.getElementById('kpiCad').textContent = a.min_cadence + ' / ' + a.avg_cadence + ' / ' + a.max_cadence + ' rpm';
      document.getElementById('kpiPwr').textContent = a.min_power + ' / ' + a.avg_power + ' / ' + a.max_power + ' W';
      document.getElementById('kpiCal').textContent = a.calories + ' kcal';
      document.getElementById('kpiFat').textContent = a.relative_effort + ' / ' + a.fatigue_index;
      document.getElementById('routeBadge').textContent = a.activity_date + ' · ' + a.distance_km + ' km · ' + a.elevation_gain_m + ' m';
      document.getElementById('aiReport').textContent = a.ai_report || "Sem relatório disponível.";
      drawRoute(a.coordinates);

      const box = document.getElementById('comparisonBox');
      if (comparison) {
        box.classList.remove('hidden');
        box.textContent = 'Rota repetida (' + comparison.previous_date + ') — ' +
          'Vel. méd: ' + (comparison.diff_speed_kmh >= 0 ? '+' : '') + comparison.diff_speed_kmh + ' km/h | ' +
          'FC méd: ' + (comparison.diff_hr_avg >= 0 ? '+' : '') + comparison.diff_hr_avg + ' bpm | ' +
          'Potência: ' + (comparison.diff_power_avg >= 0 ? '+' : '') + comparison.diff_power_avg + ' W | ' +
          'Duração: ' + (comparison.diff_duration_min >= 0 ? '+' : '') + comparison.diff_duration_min + ' min';
      } else {
        box.classList.add('hidden');
      }
    }

    function exportCurrent(fmt) {
      if (!currentActivityId) return;
      const a = document.createElement('a');
      a.href = '/api/activities/' + currentActivityId + '/export?fmt=' + fmt;
      a.download = fmt === 'json' ? 'telemetria_' + currentActivityId + '.json' : 'relatorio_' + currentActivityId + '.md';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    }

    async function removeActivity(id, ev) {
      ev.stopPropagation();
      await fetch('/api/activities/' + id, { method: 'DELETE' });
      loadAll();
    }

    async function loadAll() {
      const [acts, stats] = await Promise.all([
        fetch('/api/activities').then(r => r.json()),
        fetch('/api/stats').then(r => r.json())
      ]);
      activities = acts;
      document.getElementById('kpiKm').textContent = stats.total_km + ' km';

      const listEl = document.getElementById('actList');
      listEl.textContent = '';
      if (!acts.length) {
        const empty = document.createElement('div');
        empty.className = 'text-slate-500';
        empty.textContent = 'Nenhuma atividade enviada ainda.';
        listEl.appendChild(empty);
      } else {
        acts.forEach((a, i) => {
          const row = document.createElement('div');
          row.className = 'w-full text-left bg-black/30 hover:bg-black/50 border border-white/10 rounded-lg p-2.5 flex justify-between items-center cursor-pointer';
          row.onclick = () => selectActivity(activities[i]);

          const left = document.createElement('div');
          const title = document.createElement('div');
          title.className = 'font-semibold text-slate-100';
          title.textContent = a.activity_date + ' · ' + a.distance_km + ' km';
          const meta = document.createElement('div');
          meta.className = 'text-slate-400';
          meta.textContent = 'FC méd ' + a.avg_hr + ' bpm · ' + a.avg_speed_kmh + ' km/h · Elev ' + a.elevation_gain_m + ' m';
          left.appendChild(title);
          left.appendChild(meta);

          const right = document.createElement('div');
          right.className = 'flex items-center gap-3';
          const fad = document.createElement('span');
          fad.className = 'text-emerald-400 font-mono font-semibold';
          fad.textContent = a.fatigue_index + ' fad';
          const del = document.createElement('button');
          del.className = 'text-rose-400 hover:text-rose-300 text-xs';
          del.textContent = 'Excluir';
          del.onclick = (ev) => removeActivity(a.id, ev);
          right.appendChild(fad);
          right.appendChild(del);

          row.appendChild(left);
          row.appendChild(right);
          listEl.appendChild(row);
        });
        selectActivity(acts[0]);
      }

      const labels = Object.keys(stats.by_month);
      const values = Object.values(stats.by_month);
      if (kmChart) kmChart.destroy();
      kmChart = new Chart(document.getElementById('kmChart'), {
        type: 'bar',
        data: { labels, datasets: [{ label: 'km no mês', data: values, backgroundColor: '#10b981', borderRadius: 4 }] },
        options: { plugins: { legend: { labels: { color: '#cbd5e1' } } }, scales: { x: { ticks: { color: '#94a3b8' } }, y: { ticks: { color: '#94a3b8' } } } }
      });

      const yearEl = document.getElementById('yearTotals');
      yearEl.textContent = '';
      Object.entries(stats.by_year).forEach(([y, km]) => {
        const span = document.createElement('span');
        span.className = 'text-emerald-300';
        span.textContent = y + ': ' + km + ' km';
        yearEl.appendChild(span);
      });
    }

    async function uploadFit() {
      const inp = document.getElementById('fitInput');
      if (!inp.files.length) return;
      const fd = new FormData();
      fd.append('file', inp.files[0]);
      document.getElementById('aiReport').textContent = "Processando .fit e gerando parecer na IA...";
      const res = await fetch('/api/upload', { method: 'POST', body: fd });
      const data = await res.json();
      await loadAll();
      if (data.activity) {
        data.activity.ai_report = data.ai_report;
        selectActivity(data.activity, data.comparison);
      }
      inp.value = "";
    }

    async function askAI() {
      const q = document.getElementById('chatInput').value.trim();
      if (!q) return;
      document.getElementById('chatAnswer').textContent = "Consultando histórico na IA...";
      const res = await fetch('/api/ai/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: q })
      });
      const data = await res.json();
      document.getElementById('chatAnswer').textContent = data.answer;
    }

    function openWeatherModal() {
      document.getElementById('weatherModal').classList.remove('hidden');
      const days = ['Hoje', 'Amanhã', '+2 dias', '+3 dias', '+4 dias', '+5 dias', '+6 dias'];
      const container = document.getElementById('dayButtons');
      container.textContent = '';
      days.forEach((d, i) => {
        const btn = document.createElement('button');
        btn.className = 'bg-white/10 hover:bg-amber-500 hover:text-gray-950 px-3 py-1.5 rounded-lg text-xs font-semibold transition';
        btn.textContent = d;
        btn.onclick = () => loadWeather(i);
        container.appendChild(btn);
      });
      loadWeather(0);
    }

    async function loadWeather(daysAhead) {
      document.getElementById('weatherAdvice').textContent = "Analisando previsão de temperatura, chuva e vento...";
      const res = await fetch('/api/weather/plan?days_ahead=' + daysAhead);
      const data = await res.json();
      document.getElementById('weatherAdvice').textContent = 'Data: ' + data.date + '\\n\\n' + data.advice;
    }

    initMap();
    loadAll();
  </script>
</body>
</html>
"""

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=3005)
`;

export const DEBIAN_SETUP_GUIDE = `# Instalação no Debian 13 (Trixie) — porta 3005

mkdir -p ~/mtb_dashboard && cd ~/mtb_dashboard
python3 -m venv venv
source venv/bin/activate
pip install fastapi uvicorn python-multipart fitparse google-genai httpx

# Crie o arquivo .env (ou exporte no serviço systemd)
cat <<'EOF' > .env
GEMINI_API_KEY="SUA_CHAVE_GEMINI_AQUI"
GEMINI_MODEL="gemini-2.5-flash"
GOOGLE_MAPS_API_KEY="SUA_CHAVE_GOOGLE_MAPS_AQUI"
USER_WEIGHT_KG="78"
DEFAULT_LAT="-22.8583"
DEFAULT_LON="-47.2200"
OLLAMA_URL="http://localhost:11434/api/generate"
OLLAMA_MODEL="gemma:latest"
EOF

# Teste manual
set -a && source .env && set +a
python3 app.py`;

export const DEBIAN_SYSTEMD_UNIT = `[Unit]
Description=MTB Telemetry AI Dashboard (porta 3005)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=seu_usuario
WorkingDirectory=/home/seu_usuario/mtb_dashboard
EnvironmentFile=/home/seu_usuario/mtb_dashboard/.env
ExecStart=/home/seu_usuario/mtb_dashboard/venv/bin/uvicorn app:app --host 0.0.0.0 --port 3005
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target`;
