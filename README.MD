# CloudWeather dashboard

Search any place and see its weather, air quality and water conditions right now, on one animated glass dashboard.

**Made by [Priti Durgule](https://www.linkedin.com/in/priti-garud-53a940245/)**

![Dashboard for Pune](images/dashboard.png)

## What it shows

| Section | Details |
|:--|:--|
| Now | Temperature, min and max, feels like, humidity, condition, local time |
| Air quality | US AQI, PM2.5, PM10, ozone, NO₂, SO₂ and CO against WHO guidelines |
| Water | Rain now, today and in the next 24 hours, soil moisture, river flow, and sea level, waves and sea temperature on the coast |
| More conditions | Wind, UV, pressure, visibility, dew point, sunrise and sunset |
| Outdoor score | 0 to 100, with the reason for every point lost |
| Charts | Temperature, chance of rain and AQI for 24 hours, river flow by day, and a 7-day forecast |
| Recent searches | Saved in the database, with the values at the time of the search |

The sky changes with the weather: rain, snow, storm, fog, clouds, sun or stars. The liquid in the glass ball rises to the humidity level and moves with your pointer.

![Charts, forecast and recent searches](images/dashboard-charts.png)

## Run it on localhost

No API key is needed. Get the code first:

```bash
git clone -b dashboard-analytics https://github.com/Shivamgarud8/CloudWeather-CI-CD-Pipeline.git
cd CloudWeather-CI-CD-Pipeline
```

### Option 1: Docker, with PostgreSQL included

```bash
docker compose up --build
```

Open <http://localhost:5000>. Stop it with `docker compose down`. Your search history is kept; add `-v` to delete it too.

### Option 2: Python 3.10 or newer

```bash
python3 -m venv .venv
source .venv/bin/activate        # Windows: .venv\Scripts\activate
pip install -r requirements.txt
python app.py
```

Open <http://localhost:5000>. The history goes into a local SQLite file, `data/cloudweather.db`.

### Use your own PostgreSQL

```bash
createdb cloudweather
cp .env.example .env
```

Set the address in `.env`, then run `python app.py`. The table is created on the first start.

```
DATABASE_URL=postgresql://USER:PASSWORD@localhost:5432/cloudweather
```

`.env` is ignored by git, so your password stays on your machine.

## API

| Request | Result |
|:--|:--|
| `GET /api/dashboard?city=Pune` | Everything the dashboard shows |
| `GET /api/dashboard?lat=18.52&lon=73.86&name=Pune` | The same, by coordinates |
| `GET /api/search?q=pun` | Place suggestions |
| `GET /api/history` | Latest saved values for recent places |
| `DELETE /api/history` | Clear the history |
| `GET /health` | App and database status |

Add `save=0` to a dashboard request to keep it out of the history.

```bash
curl "http://localhost:5000/api/dashboard?city=Pune"
```

Errors come back as `{"error": "..."}` with a matching status: 400 for bad input, 404 for an unknown place, 502 or 504 when the weather service fails. Results are cached for 10 minutes.

### How the outdoor score works

It starts at 100 and loses points for:

| Reason | Points lost | Most |
|:--|:--|:--|
| Feels-like temperature below 18°C or above 28°C | 2 per degree | 40 |
| AQI above 50 | 0.3 per AQI point | 40 |
| Chance of rain this hour | 0.2 per percent | 20 |
| UV index above 5 | 4 per step | 15 |
| Wind above 30 km/h | 0.7 per km/h | 15 |

It is a simple guide made for this project, not an official index.

## Project files

```
app.py                Pages and API routes
weather_service.py    Open-Meteo calls, scores and advice
database.py           Search history (PostgreSQL or SQLite)
templates/, static/   The dashboard page, styles, charts and animation
tests/                Tests that run without internet
Dockerfile, docker-compose.yml
```

## Tests

```bash
pip install -r requirements-dev.txt
pytest
```

## Common problems

| Problem | Fix |
|:--|:--|
| Port 5000 is in use | Run `PORT=5050 python app.py`, or change `5000:5000` to `5050:5000` in `docker-compose.yml` |
| "Search history is off: No module named '_sqlite3'" | Your Python was built without SQLite. Create the venv with `/usr/bin/python3`, or set `DATABASE_URL` |
| "Use my location" does nothing | Browsers allow it only on `localhost` or HTTPS, and only after you give permission |

## Credits

- Dashboard: [Priti Durgule](https://www.linkedin.com/in/priti-garud-53a940245/)
- Original CloudWeather project: [Shivam Garud](https://github.com/Shivamgarud8)
- Data: [Open-Meteo](https://open-meteo.com/) (CC BY 4.0), with air quality from CAMS and river flow from GloFAS
