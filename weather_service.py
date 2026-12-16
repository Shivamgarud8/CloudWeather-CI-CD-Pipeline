"""Fetches weather, air and water data from Open-Meteo and shapes it for the dashboard.

Open-Meteo needs no API key. The forecast is required; air quality, river and
sea data are optional, so a failure there leaves that section empty instead of
breaking the whole dashboard.
"""
import logging
import threading
import time
from concurrent.futures import ThreadPoolExecutor

import requests
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry

logger = logging.getLogger(__name__)

GEOCODE_URL = "https://geocoding-api.open-meteo.com/v1/search"
FORECAST_URL = "https://api.open-meteo.com/v1/forecast"
AIR_URL = "https://air-quality-api.open-meteo.com/v1/air-quality"
FLOOD_URL = "https://flood-api.open-meteo.com/v1/flood"
MARINE_URL = "https://marine-api.open-meteo.com/v1/marine"

TIMEOUT = (4, 10)  # connect, read (seconds)
CACHE_SECONDS = 600
CACHE_MAX_ITEMS = 500
CHART_HOURS = 24

WEATHER_CODES = {
    0: ("Clear sky", "clear"), 1: ("Mainly clear", "clear"),
    2: ("Partly cloudy", "cloudy"), 3: ("Overcast", "cloudy"),
    45: ("Fog", "fog"), 48: ("Freezing fog", "fog"),
    51: ("Light drizzle", "rain"), 53: ("Drizzle", "rain"), 55: ("Heavy drizzle", "rain"),
    56: ("Light freezing drizzle", "rain"), 57: ("Freezing drizzle", "rain"),
    61: ("Light rain", "rain"), 63: ("Rain", "rain"), 65: ("Heavy rain", "rain"),
    66: ("Light freezing rain", "rain"), 67: ("Freezing rain", "rain"),
    71: ("Light snow", "snow"), 73: ("Snow", "snow"), 75: ("Heavy snow", "snow"),
    77: ("Snow grains", "snow"),
    80: ("Light showers", "rain"), 81: ("Showers", "rain"), 82: ("Violent showers", "rain"),
    85: ("Light snow showers", "snow"), 86: ("Heavy snow showers", "snow"),
    95: ("Thunderstorm", "storm"), 96: ("Thunderstorm with hail", "storm"),
    99: ("Severe thunderstorm with hail", "storm"),
}

# US AQI bands: upper limit, label, status, advice
AQI_BANDS = [
    (50, "Good", "good", "Air is clean. Good for outdoor activity."),
    (100, "Moderate", "warning", "Fine for most people. Very sensitive people may notice it."),
    (150, "Unhealthy for sensitive groups", "serious",
     "Children, older people and anyone with asthma should limit long outdoor effort."),
    (200, "Unhealthy", "serious", "Cut down on long outdoor effort. A mask helps."),
    (300, "Very unhealthy", "critical", "Avoid outdoor effort and keep windows closed."),
    (float("inf"), "Hazardous", "critical", "Stay indoors and use an air purifier if you have one."),
]

# WHO 2021 guideline levels in µg/m³ (24-hour mean; ozone is an 8-hour mean)
POLLUTANTS = [
    ("pm2_5", "PM2.5", 15), ("pm10", "PM10", 45), ("ozone", "Ozone (O₃)", 100),
    ("nitrogen_dioxide", "Nitrogen dioxide (NO₂)", 25),
    ("sulphur_dioxide", "Sulphur dioxide (SO₂)", 40),
    ("carbon_monoxide", "Carbon monoxide (CO)", 4000),
]


class WeatherError(Exception):
    """An error whose message is safe to show to the user."""
    status = 502


class PlaceNotFound(WeatherError):
    status = 404


class UpstreamTimeout(WeatherError):
    status = 504


def _make_session():
    session = requests.Session()
    retry = Retry(total=2, connect=2, read=1, backoff_factor=0.3,
                  status_forcelist=(500, 502, 503, 504), allowed_methods=("GET",),
                  raise_on_status=False)
    session.mount("https://", HTTPAdapter(max_retries=retry, pool_maxsize=20))
    return session


_session = _make_session()
_cache = {}
_cache_lock = threading.Lock()


def _get_json(url, params):
    """GET with retries and a short cache. Raises WeatherError on any failure."""
    key = (url, tuple(sorted(params.items())))
    now = time.monotonic()
    with _cache_lock:
        hit = _cache.get(key)
        if hit and now - hit[0] < CACHE_SECONDS:
            return hit[1]

    try:
        response = _session.get(url, params=params, timeout=TIMEOUT)
        data = response.json()
    except requests.exceptions.Timeout as exc:
        raise UpstreamTimeout("The weather service took too long to answer. Try again.") from exc
    except (requests.exceptions.RequestException, ValueError) as exc:
        raise WeatherError("Could not reach the weather service. Check the connection and try again.") from exc

    if response.status_code == 429:
        raise WeatherError("The weather service is busy right now. Try again in a minute.")
    if response.status_code != 200 or not isinstance(data, dict):
        logger.warning("Upstream %s returned %s", url, response.status_code)
        raise WeatherError("The weather service returned an error. Try again.")

    with _cache_lock:
        if len(_cache) >= CACHE_MAX_ITEMS:
            _cache.clear()
        _cache[key] = (now, data)
    return data


def clear_cache():
    with _cache_lock:
        _cache.clear()


def search_places(query, count=6):
    data = _get_json(GEOCODE_URL, {"name": query, "count": count, "language": "en", "format": "json"})
    return [{
        "name": item["name"],
        "region": item.get("admin1") or "",
        "country": item.get("country") or "",
        "latitude": item["latitude"],
        "longitude": item["longitude"],
    } for item in data.get("results") or []]


def find_place(query):
    matches = search_places(query)
    if not matches:
        raise PlaceNotFound(f"No place found for “{query}”. Check the spelling or try a nearby city.")
    return matches[0]


def _optional(url, params):
    try:
        return _get_json(url, params)
    except WeatherError as exc:
        logger.warning("Optional data missing from %s: %s", url, exc)
        return None


def build_dashboard(place):
    """Return everything the dashboard shows for one place."""
    where = {"latitude": round(place["latitude"], 4), "longitude": round(place["longitude"], 4)}
    with ThreadPoolExecutor(max_workers=4) as pool:
        forecast = pool.submit(_get_json, FORECAST_URL, {
            **where, "timezone": "auto", "forecast_days": 7, "wind_speed_unit": "kmh",
            "current": "temperature_2m,relative_humidity_2m,apparent_temperature,is_day,precipitation,"
                       "weather_code,cloud_cover,pressure_msl,wind_speed_10m,wind_direction_10m,wind_gusts_10m",
            "hourly": "temperature_2m,apparent_temperature,precipitation_probability,precipitation,"
                      "dew_point_2m,visibility,uv_index,soil_moisture_0_to_1cm",
            "daily": "weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,"
                     "precipitation_probability_max,uv_index_max,sunrise,sunset",
        })
        air = pool.submit(_optional, AIR_URL, {
            **where, "timezone": "auto", "forecast_days": 2, "hourly": "us_aqi",
            "current": "us_aqi," + ",".join(key for key, _, _ in POLLUTANTS),
        })
        flood = pool.submit(_optional, FLOOD_URL, {
            # Values older than about six days come from another model run and do not line up.
            **where, "daily": "river_discharge", "past_days": 5, "forecast_days": 7,
        })
        marine = pool.submit(_optional, MARINE_URL, {
            **where, "timezone": "auto",
            "current": "wave_height,sea_level_height_msl,sea_surface_temperature",
        })
        return shape_dashboard(place, forecast.result(), air.result(), flood.result(), marine.result())


def _start_index(times, now):
    """Index of the hour that contains `now`. ISO times sort as plain strings."""
    hour = now[:13] + ":00"
    return next((i for i, t in enumerate(times) if t >= hour), 0)


def shape_dashboard(place, forecast, air, flood, marine):
    current, hourly, daily = forecast["current"], forecast["hourly"], forecast["daily"]
    now = current["time"]
    start = _start_index(hourly["time"], now)
    window = slice(start, start + CHART_HOURS)
    condition, scene = WEATHER_CODES.get(current["weather_code"], ("Unknown", "cloudy"))

    def this_hour(name):
        values = hourly[name]
        return values[start] if start < len(values) else None

    visibility = this_hour("visibility")
    rain_24h = [v for v in hourly["precipitation"][window] if v is not None]

    result = {
        "place": {**place, "timezone": forecast.get("timezone"), "local_time": now},
        "current": {
            "temperature": current["temperature_2m"],
            "feels_like": current["apparent_temperature"],
            "condition": condition,
            "scene": scene,
            "is_day": bool(current["is_day"]),
            "humidity": current["relative_humidity_2m"],
            "dew_point": this_hour("dew_point_2m"),
            "pressure": current["pressure_msl"],
            "cloud_cover": current["cloud_cover"],
            "wind_speed": current["wind_speed_10m"],
            "wind_gusts": current["wind_gusts_10m"],
            "wind_direction": current["wind_direction_10m"],
            "visibility_km": None if visibility is None else round(visibility / 1000, 1),
            "uv_index": this_hour("uv_index"),
        },
        "today": {
            "min": daily["temperature_2m_min"][0],
            "max": daily["temperature_2m_max"][0],
            "uv_max": daily["uv_index_max"][0],
            "sunrise": daily["sunrise"][0],
            "sunset": daily["sunset"][0],
        },
        "air": _shape_air(air),
        "water": {
            "rain_now_mm": current["precipitation"],
            "rain_today_mm": daily["precipitation_sum"][0],
            "rain_next_24h_mm": round(sum(rain_24h), 1),
            "soil_moisture_pct": _percent(this_hour("soil_moisture_0_to_1cm")),
            "river": _shape_river(flood, now[:10]),
            "sea": _shape_sea(marine),
        },
        "hourly": {
            "time": hourly["time"][window],
            "temperature": hourly["temperature_2m"][window],
            "feels_like": hourly["apparent_temperature"][window],
            "rain_probability": hourly["precipitation_probability"][window],
            "uv_index": hourly["uv_index"][window],
        },
        "daily": [{
            "date": daily["time"][i],
            "condition": WEATHER_CODES.get(daily["weather_code"][i], ("Unknown", "cloudy"))[0],
            "scene": WEATHER_CODES.get(daily["weather_code"][i], ("Unknown", "cloudy"))[1],
            "min": daily["temperature_2m_min"][i],
            "max": daily["temperature_2m_max"][i],
            "rain_mm": daily["precipitation_sum"][i],
            "rain_probability": daily["precipitation_probability_max"][i],
        } for i in range(len(daily["time"]))
            if daily["temperature_2m_min"][i] is not None and daily["temperature_2m_max"][i] is not None],
    }
    result["outdoor"] = outdoor_score(result)
    result["insights"] = make_insights(result)
    return result


def _percent(fraction):
    return None if fraction is None else round(fraction * 100)


def classify_aqi(aqi):
    for limit, label, status, advice in AQI_BANDS:
        if aqi <= limit:
            return {"label": label, "status": status, "advice": advice}


def _shape_air(air):
    current = (air or {}).get("current") or {}
    if current.get("us_aqi") is None:
        return None
    times, values = air["hourly"]["time"], air["hourly"]["us_aqi"]
    start = _start_index(times, current["time"])
    return {
        "aqi": round(current["us_aqi"]),
        **classify_aqi(current["us_aqi"]),
        "pollutants": [
            {"key": key, "name": name, "value": current[key], "guideline": guideline}
            for key, name, guideline in POLLUTANTS if current.get(key) is not None
        ],
        "hourly": {"time": times[start:start + CHART_HOURS], "aqi": values[start:start + CHART_HOURS]},
    }


def _shape_river(flood, today):
    daily = (flood or {}).get("daily") or {}
    pairs = [(t, v) for t, v in zip(daily.get("time", []), daily.get("river_discharge", [])) if v is not None]
    now = dict(pairs).get(today)
    if now is None:
        return None
    return {"now": now, "time": [t for t, _ in pairs], "flow": [v for _, v in pairs]}


def _shape_sea(marine):
    current = (marine or {}).get("current") or {}
    if current.get("wave_height") is None and current.get("sea_level_height_msl") is None:
        return None
    return {
        "level_m": current.get("sea_level_height_msl"),
        "wave_m": current.get("wave_height"),
        "temperature": current.get("sea_surface_temperature"),
    }


def outdoor_score(data):
    """Score from 0 to 100 for being outside right now, with the reason for every point lost."""
    current = data["current"]
    feels = current["feels_like"]
    rain_chance = next((v for v in data["hourly"]["rain_probability"] if v is not None), 0)
    penalties = [
        ("Temperature", min(40, 2 * max(18 - feels, feels - 28, 0))),
        ("Air quality", min(40, 0.3 * max((data["air"] or {}).get("aqi", 0) - 50, 0))),
        ("UV", min(15, 4 * max((current["uv_index"] or 0) - 5, 0))),
        ("Rain chance", min(20, 0.2 * rain_chance)),
        ("Wind", min(15, 0.7 * max(current["wind_speed"] - 30, 0))),
    ]
    penalties = [{"name": name, "points": round(points)} for name, points in penalties]
    score = max(0, 100 - sum(p["points"] for p in penalties))
    label = "Great" if score >= 80 else "Good" if score >= 60 else "Fair" if score >= 40 else "Poor"
    return {"score": score, "label": label, "penalties": [p for p in penalties if p["points"] > 0]}


def make_insights(data):
    """Short plain-language notes, most useful first."""
    current, today, water, hourly = data["current"], data["today"], data["water"], data["hourly"]
    notes = []

    if data["air"]:
        notes.append({"topic": "Air", "text": data["air"]["advice"]})

    wet = next(((t, p) for t, p in zip(hourly["time"], hourly["rain_probability"]) if p is not None and p >= 50), None)
    if water["rain_now_mm"]:
        notes.append({"topic": "Rain", "text": f"It is raining now. Expect {water['rain_next_24h_mm']} mm over the next 24 hours."})
    elif wet:
        notes.append({"topic": "Rain", "text": f"Rain is likely around {wet[0][11:16]} ({wet[1]}% chance). Carry an umbrella."})
    else:
        notes.append({"topic": "Rain", "text": "No rain likely in the next 24 hours."})

    peak_uv = max((v for v in hourly["uv_index"] if v is not None), default=None)
    if peak_uv is not None and peak_uv >= 6:
        at = hourly["time"][hourly["uv_index"].index(peak_uv)][11:16]
        notes.append({"topic": "Sun", "text": f"UV peaks at {peak_uv:.0f} around {at}. Use sunscreen and find shade."})

    if current["feels_like"] >= 35:
        notes.append({"topic": "Heat", "text": f"It feels like {current['feels_like']:.0f}°C. Drink water often and rest in the shade."})
    elif current["feels_like"] <= 5:
        notes.append({"topic": "Cold", "text": f"It feels like {current['feels_like']:.0f}°C. Dress in layers."})
    elif today["max"] - today["min"] >= 12:
        notes.append({"topic": "Temperature", "text": f"Big swing today, from {today['min']:.0f}°C to {today['max']:.0f}°C. Take a layer for the cool hours."})

    if current["wind_gusts"] >= 50:
        notes.append({"topic": "Wind", "text": f"Gusts reach {current['wind_gusts']:.0f} km/h. Secure loose things outside."})
    return notes[:4]
