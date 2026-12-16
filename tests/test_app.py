"""Runs without internet: every Open-Meteo call is replaced with fixed data."""
from types import SimpleNamespace

import pytest
import requests

import app as app_module
import weather_service as weather
from database import History, database_url

HOURS = [f"2026-12-{16 + h // 24:02d}T{h % 24:02d}:00" for h in range(48)]
DAYS = [f"2026-12-{16 + d}" for d in range(7)]
PUNE = {"name": "Pune", "admin1": "Maharashtra", "country": "India", "latitude": 18.52, "longitude": 73.86}


def responses():
    return {
        weather.GEOCODE_URL: {"results": [PUNE]},
        weather.FORECAST_URL: {
            "timezone": "Asia/Kolkata",
            "current": {"time": "2026-12-16T10:30", "temperature_2m": 26.3, "relative_humidity_2m": 45,
                        "apparent_temperature": 27.3, "is_day": 1, "precipitation": 0.0, "weather_code": 0,
                        "cloud_cover": 13, "pressure_msl": 1017.4, "wind_speed_10m": 1.8,
                        "wind_direction_10m": 45, "wind_gusts_10m": 14.4},
            "hourly": {"time": HOURS, "temperature_2m": list(range(48)), "apparent_temperature": [20.0] * 48,
                       "precipitation_probability": [0] * 15 + [70] + [0] * 32, "precipitation": [0.5] * 48,
                       "dew_point_2m": [13.0] * 48, "visibility": [14000.0] * 48, "uv_index": [3.0] * 48,
                       "soil_moisture_0_to_1cm": [0.123] * 48},
            "daily": {"time": DAYS, "weather_code": [0] * 7, "temperature_2m_max": [30.0] * 7,
                      "temperature_2m_min": [14.0] * 7, "precipitation_sum": [0.0] * 7,
                      "precipitation_probability_max": [10] * 7, "uv_index_max": [7.0] * 7,
                      "sunrise": [d + "T07:00" for d in DAYS], "sunset": [d + "T18:00" for d in DAYS]},
        },
        weather.AIR_URL: {
            "current": {"time": "2026-12-16T10:30", "us_aqi": 155, "pm2_5": 48.2, "pm10": 51.2, "ozone": 121.0,
                        "nitrogen_dioxide": 8.7, "sulphur_dioxide": 15.8, "carbon_monoxide": 599.0},
            "hourly": {"time": HOURS, "us_aqi": list(range(100, 148))},
        },
        weather.FLOOD_URL: {"daily": {"time": DAYS, "river_discharge": [1.65] * 7}},
        weather.MARINE_URL: {"current": {"wave_height": None, "sea_level_height_msl": None,
                                         "sea_surface_temperature": None}},
    }


@pytest.fixture
def upstream(monkeypatch):
    """Mutable map of URL to JSON body, or to an exception to raise."""
    data = responses()

    def fake_get(url, params, timeout):
        body = data[url]
        if isinstance(body, Exception):
            raise body
        return SimpleNamespace(status_code=data.get("status", 200), json=lambda: body)

    monkeypatch.setattr(weather._session, "get", fake_get)
    weather.clear_cache()
    app_module.history.clear()
    return data


@pytest.fixture
def client(upstream):
    return app_module.app.test_client()


def test_dashboard_by_city(client):
    response = client.get("/api/dashboard?city=Pune")
    data = response.get_json()
    assert response.status_code == 200
    assert data["place"]["name"] == "Pune" and data["place"]["local_time"] == "2026-12-16T10:30"
    assert data["current"]["humidity"] == 45
    assert (data["today"]["min"], data["today"]["max"]) == (14.0, 30.0)
    assert data["air"]["aqi"] == 155 and data["air"]["label"] == "Unhealthy"
    assert data["water"]["river"]["now"] == 1.65 and data["water"]["soil_moisture_pct"] == 12
    assert data["water"]["sea"] is None
    assert len(data["daily"]) == 7


def test_hourly_window_starts_at_the_current_local_hour(client):
    data = client.get("/api/dashboard?city=Pune").get_json()
    assert data["hourly"]["time"][0] == "2026-12-16T10:00"
    assert data["hourly"]["temperature"][0] == 10 and len(data["hourly"]["time"]) == 24
    assert data["air"]["hourly"]["aqi"][0] == 110
    assert data["water"]["rain_next_24h_mm"] == 12.0
    assert any("15:00" in note["text"] for note in data["insights"] if note["topic"] == "Rain")


def test_dashboard_by_coordinates(client):
    data = client.get("/api/dashboard?lat=1.5&lon=2.5&name=Here").get_json()
    assert data["place"]["name"] == "Here" and data["place"]["latitude"] == 1.5


@pytest.mark.parametrize("query", ["", "?city=", "?lat=95&lon=0", "?lat=10", "?lat=nan&lon=0", "?lat=x&lon=y"])
def test_bad_input(client, query):
    response = client.get("/api/dashboard" + query)
    assert response.status_code == 400 and response.get_json()["error"]


def test_unknown_city(client, upstream):
    upstream[weather.GEOCODE_URL] = {}
    response = client.get("/api/dashboard?city=zzqqxx")
    assert response.status_code == 404 and "zzqqxx" in response.get_json()["error"]


@pytest.mark.parametrize("error,status", [(requests.exceptions.ReadTimeout(), 504),
                                          (requests.exceptions.ConnectionError(), 502)])
def test_forecast_failure(client, upstream, error, status):
    upstream[weather.FORECAST_URL] = error
    assert client.get("/api/dashboard?city=Pune").status_code == status


def test_optional_sources_can_fail(client, upstream):
    for url in (weather.AIR_URL, weather.FLOOD_URL, weather.MARINE_URL):
        upstream[url] = requests.exceptions.ConnectionError()
    response = client.get("/api/dashboard?city=Pune")
    data = response.get_json()
    assert response.status_code == 200
    assert data["air"] is None and data["water"]["river"] is None and data["water"]["sea"] is None


def test_history_keeps_latest_per_place(client):
    client.get("/api/dashboard?city=Pune")
    client.get("/api/dashboard?city=Pune")
    client.get("/api/dashboard?lat=1&lon=2&name=Other")
    client.get("/api/dashboard?lat=3&lon=4&name=Hidden&save=0")
    rows = client.get("/api/history").get_json()["results"]
    assert [row["name"] for row in rows] == ["Other", "Pune"]
    assert rows[1]["aqi"] == 155 and rows[1]["searched_at"].endswith("+00:00")
    client.delete("/api/history")
    assert client.get("/api/history").get_json()["results"] == []


def test_weather_works_when_database_is_down(client, monkeypatch):
    monkeypatch.setattr(app_module, "history", History("postgresql+psycopg://u:p@127.0.0.1:1/none"))
    assert client.get("/api/dashboard?city=Pune").status_code == 200
    assert client.get("/api/history").status_code == 503
    assert client.get("/health").get_json()["database"]["connected"] is False


def test_outdoor_score_explains_lost_points(client):
    outdoor = client.get("/api/dashboard?city=Pune").get_json()["outdoor"]
    assert outdoor["score"] == 100 - sum(p["points"] for p in outdoor["penalties"])
    assert outdoor["penalties"] == [{"name": "Air quality", "points": 32}]


@pytest.mark.parametrize("given", ["postgres://u:p@h/db", "postgresql://u:p@h/db"])
def test_database_url_gets_the_driver(monkeypatch, given):
    monkeypatch.setenv("DATABASE_URL", given)
    assert database_url() == "postgresql+psycopg://u:p@h/db"


def test_page_has_the_credit(client):
    html = client.get("/").get_data(as_text=True)
    assert "Priti Durgule" in html and "https://www.linkedin.com/in/priti-garud-53a940245/" in html
