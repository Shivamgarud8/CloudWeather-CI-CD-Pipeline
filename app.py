import logging
import math
import os

from dotenv import load_dotenv
from flask import Flask, jsonify, render_template, request

load_dotenv()

import weather_service as weather  # noqa: E402  (needs .env loaded first)
from database import History  # noqa: E402

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
logger = logging.getLogger(__name__)

app = Flask(__name__)
history = History()


def bad_request(message):
    return jsonify({"error": message}), 400


@app.get("/")
def index():
    return render_template("index.html")


@app.get("/health")
def health():
    return jsonify({"status": "ok", "database": {"type": history.kind, "connected": history.is_up()}})


@app.get("/api/search")
def search():
    """Place suggestions. /api/search?q=pun"""
    query = request.args.get("q", "").strip()[:100]
    return jsonify({"results": weather.search_places(query) if len(query) >= 2 else []})


@app.get("/api/dashboard")
def dashboard():
    """All conditions for one place. /api/dashboard?city=Pune or ?lat=18.52&lon=73.86&name=Pune

    Add save=0 to leave the lookup out of the search history.
    """
    args = request.args
    if "lat" in args or "lon" in args:
        latitude, longitude = args.get("lat", type=float), args.get("lon", type=float)
        valid = (latitude is not None and longitude is not None
                 and math.isfinite(latitude) and math.isfinite(longitude)
                 and abs(latitude) <= 90 and abs(longitude) <= 180)
        if not valid:
            return bad_request("lat must be between -90 and 90, and lon between -180 and 180.")
        place = {
            "name": args.get("name", "").strip()[:100] or "Selected location",
            "region": args.get("region", "").strip()[:100],
            "country": args.get("country", "").strip()[:100],
            "latitude": latitude, "longitude": longitude,
        }
    else:
        city = args.get("city", "").strip()[:100]
        if not city:
            return bad_request("Enter a city name.")
        place = weather.find_place(city)

    data = weather.build_dashboard(place)
    if args.get("save") != "0":
        history.save(data)
    return jsonify(data)


@app.get("/api/history")
def list_history():
    rows = history.recent()
    if rows is None:
        return jsonify({"error": "Search history is unavailable because the database is not reachable."}), 503
    return jsonify({"results": rows, "database": history.kind})


@app.delete("/api/history")
def clear_history():
    if not history.clear():
        return jsonify({"error": "Could not clear the history."}), 503
    return jsonify({"cleared": True})


@app.errorhandler(weather.WeatherError)
def weather_error(error):
    return jsonify({"error": str(error)}), error.status


@app.errorhandler(500)
def server_error(_error):
    return jsonify({"error": "Something went wrong on the server. Try again."}), 500


if __name__ == "__main__":
    app.run(host="127.0.0.1", port=int(os.getenv("PORT") or 5000))
