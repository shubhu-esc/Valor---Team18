# Watchout - Team Valor

**Live website: [shubhu-esc.github.io/Valor---Team18](https://shubhu-esc.github.io/Valor---Team18/)**


Team Name : VALOR
Team No. : 18

Team Members: 
Shubham Yadav - Coder
Mohammad Danish Iqbal - Leader
Ishwor Shakya - Pitcher
Anupam Adhikhari - Researcher

Project Name: Watchout 

Watchout is a data-driven planning prototype for urban heat and cooling in 12 Nepalese cities. It shows where to look first for shade and greening, and gives preliminary, rule-based guidance for a single site. It has not been validated against field measurements and is not an engineering tool.


Modu


![Watchout showing Kathmandu: a heat-risk grid over the city map, data-status chips in the header and a ranked list of localities in the side panel](docs/img/map.jpg)

| 12 cities | 300 m grid cells | 5 map layers | 0 API keys |
|---|---|---|---|
| Kathmandu, Lalitpur, Bhaktapur, Pokhara, Bharatpur, Biratnagar, Birgunj, Janakpur, Butwal, Nepalgunj, Dhangadhi, Dharan | about 7 × 7 km per city centre | heat index, surface temperature, green cover, NDVI, opportunity | no accounts or secrets anywhere |

## How to use it
All screenshots are from the live website. Everything also works on a phone: the side panel becomes a sheet that opens with **Show panel**.

### 1. Pick a city and check what data is loaded
Choose a city in the header, or open a link such as `?city=pokhara`. The chips under the header say where each value comes from, for example *Forecast: 17:00 NPT*, *Surface temp.: Landsat 2024*, *NDVI: Sentinel-2 2024*, *Land cover: 2021*, *OSM: 2026-12-13* and *Stations: not connected*. Hover a chip to see the full source.

### 2. Switch map layers and read the legend
The buttons at the top of the map change what the grid shows:
- **Heat index:** combined risk from surface heat, buildings and lack of vegetation;
- **Surface temp.:** Landsat land-surface temperature in °C;
- **Green cover** and **NDVI:** how much vegetation there is;
- **Opportunity:** where cooling action would help most.

Colours are fifths of the city, from "bottom 20%" to "top 20%". A red cell means "among the hottest in this city", not a fixed temperature. Hatched cells have no valid data and are never ranked.

### 3. Choose who you are planning for, then open an area
**View for** tailors the advice: *Municipality & community*, *Residents*, *Home planning*, or *Schools, institutions & businesses*. The **Areas** tab ranks named localities by opportunity score. Click one, or any cell on the map, to see:
- a summary card with heat rank, surface temperature, vegetation and opportunity;
- a map popup listing each input, its source and the full score breakdown;
- why the area was flagged, general cooling ideas and the caveats.

![Balaju, Kathmandu, selected: the popup shows 37.9 °C surface temperature, NDVI 0.17, vegetation 2% and built-up 97%, and the side panel shows its summary card](docs/img/area.jpg)

### 4. Check the weather
The **Weather** tab shows the Open-Meteo forecast for one point in the city: temperature, feels-like, humidity, wind, cloud and rain, an hourly table for the next 48 hours and a 7-day summary. It flags a thunderstorm signal when the forecast shows storm weather codes or high atmospheric instability. These are model forecasts, not station readings; DHM remains the official source for alerts.

![Weather tab with the current forecast and an hourly table](docs/img/weather.jpg)

### 5. Compare cities and see data coverage
**Cities & coverage** shows, for every city, which layers are loaded and how many clear satellite scenes went into its surface temperature. Click a city name to open it. **Weather now** compares all 12 cities at the same forecast time; it gives context, not a ranking of which city is hottest.

![Data coverage table for all 12 cities](docs/img/cities.jpg)

### 6. Plan a single site
Press **Plan a site**, then click the plot on the map or search for a neighbourhood, school or park. Add what you know: use (home, school, institution or business), plot width and depth, which edge faces the road, its bearing, floors and neighbours. Every field is optional; more detail gives more specific advice. Nothing you enter leaves the browser.

![Plan a site form](docs/img/planner.jpg)

### 7. Read, print or download the report
The report combines your entries with the cell's satellite and map data. It covers sun and shade by orientation, ventilation, planting, and what to ask a professional. Each line is labelled *YOUR ENTRY*, *SATELLITE*, *OSM*, *FORECAST MODEL* or *GENERAL RULE*, so you can see what it rests on. Use **Print / save report as PDF** or **Download report (.html)** to keep it.

![Preliminary planning guidance report for a school plot in Kathmandu](docs/img/report.jpg)

## Data
Every city uses the same sources and processing. A missing value stays missing: it is never filled with 0 or borrowed from another city. Details are in [DATA.md](DATA.md) and [METHODOLOGY.md](METHODOLOGY.md).

| Layer | Source | Period | Per 300 m cell |
|---|---|---|---|
| Land-surface temperature | Landsat 8/9 Collection 2 Level 2 (USGS), via Microsoft Planetary Computer | pre-monsoon 2024 | median °C across clear scenes, morning overpass (about 10:30) |
| NDVI | Sentinel-2 L2A (Copernicus), via Microsoft Planetary Computer | pre-monsoon 2024 | median vegetation index across clear scenes |
| Built-up, vegetation, trees, water | ESA WorldCover 10 m | 2021 | share of the cell in each class |
| Parks, green spaces, schools, place names | OpenStreetMap snapshot | 2026-12-13 | mapped features, names and types only |
| Weather | Open-Meteo forecast model | live, cached | one forecast point per city |

Clear Landsat scenes behind each city's surface temperature (more scenes give a steadier median):

| City | Scenes |
|---|---|
| Nepalgunj | 29 |
| Janakpur | 27 |
| Dharan | 26 |
| Biratnagar | 25 |
| Bharatpur | 14 |
| Pokhara | 11 |
| Kathmandu & Lalitpur (shared grid) | 10 |
| Bhaktapur, Birgunj, Dhangadhi | 10 each |
| Butwal | 5 (treat with more caution) |

## Scores
Scores rank cells **within one city**. The weights are prototype choices and are shown in every map popup.

| Score | Formula |
|---|---|
| Heat-risk index | `0.5·surface temp + 0.3·built-up + 0.2·(1 − vegetation)` |
| Opportunity | `0.5·heat risk + 0.3·(1 − vegetation) + 0.2·open space` |

- Surface temperature is scaled between the city's own 2nd and 98th percentiles.
- Open space is 0, 0.5 or 1 depending on mapped parks and green areas, and *unknown* (not 0) when map data is missing.
- A cell missing any input gets no score.
- Classes cannot be compared between cities: elevation and surface type differ a lot between the hills and the Terai.

## How it is built
```
processing scripts  →  validated data/  →  FastAPI read-only API  →  static web app (Leaflet)
(Landsat, Sentinel-2,   (grids, OSM,        (/api/v1, weather cache,   (HTML, CSS, JS,
 WorldCover, OSM)        manifest)           security headers)          no build step)
```
- **Live website:** GitHub Pages cannot run Python. On every push to `main`, a GitHub Actions workflow runs the tests, pre-renders the API as JSON files and publishes the site; the visitor's browser then fetches the weather.
- **Security:** GET-only API, a strict content security policy, an origin allowlist, per-IP rate limiting, JSON errors without stack traces, and OSM tags reduced to names and feature types. See [SECURITY.md](SECURITY.md).
- **Checks:** 8 automated tests, a data validator, and a browser self-check that weights sum to 1, scores stay in range and missing inputs give no score.

## Limitations
- Surface temperature is not air temperature or human heat exposure. It covers one season (2024) at a morning overpass, not the afternoon peak.
- Land cover is from 2021, so newer buildings or tree loss are missing.
- OpenStreetMap is incomplete: an unmapped park may still exist.
- No weather-station data is connected yet (DHM observations are available only by formal request).
- The weights are not calibrated. Next steps are field temperature transects, station validation, and review with ward engineers, schools and foresters.
- Site guidance is general: check local bylaws and consult a qualified architect or engineer.

## Technical overview

- **Backend:** a small FastAPI app (`backend/`). It serves the versioned read-only API, the bundled datasets and a cached Open-Meteo proxy, plus the static frontend in `web/`.
- **Frontend:** static HTML, CSS and JS with no build step. Leaflet and osmtogeojson are vendored in `web/vendor/`.
- **No API keys, accounts or secrets** are needed anywhere (see `.env.example`).

## Run
```powershell
python -m venv .venv
.venv\Scripts\python -m pip install -r requirements.txt
.venv\Scripts\python -m uvicorn backend.main:app --port 8000
```
Open http://localhost:8000. Choose a city in the header, or use `?city=<id>` (ids are in `data/cities.json`).

**Offline / demo mode:**
```powershell
$env:WATCHOUT_OFFLINE = "1"; .venv\Scripts\python -m uvicorn backend.main:app --port 8000
```
Every dataset is bundled. Weather then comes only from the SQLite cache (`var/cache.sqlite3`): if a forecast was cached earlier it is shown as **stale**, with its age; otherwise "unavailable". Basemap tiles still need the network; the data grid draws without them.

**Production:** set `WATCHOUT_ENV=production` and `WATCHOUT_ALLOWED_ORIGINS=https://your.domain`, and run behind an HTTPS reverse proxy (see `SECURITY.md`).

**Browser switches** (also linked under *Data & method*):
- `?demo=sample`: replaces the real surface temperature with a synthetic SAMPLE, clearly labelled, for method demos;
- `?osm=off`: simulates missing OpenStreetMap data;
- `?wx=off`: simulates a weather failure.

## GitHub Pages (static website)
Live site: [shubhu-esc.github.io/Valor---Team18](https://shubhu-esc.github.io/Valor---Team18/)

GitHub Pages cannot run Python, so `.github/workflows/pages.yml` runs the tests and then `scripts/build_static.py` on every push to `main`, and deploys the result.
- The build copies `web/` and pre-renders every read-only API response as JSON (`api/v1/...json`). Only validated grids are published.
- The page is marked `data-mode="static"` and carries a Content-Security-Policy meta tag.
- On Pages, weather is fetched **by the visitor's browser** from the same fixed Open-Meteo request and cached in `localStorage` (15 min; 30 min for the comparison). If Open-Meteo fails, a stale copy is shown with its age, or "unavailable".
- There is no server-side rate limit or cache, and GitHub controls the HTTP headers.

One-time setup: repository **Settings → Pages → Source: GitHub Actions**.

Local preview of the static build: `python scripts/build_static.py`, then `python -m http.server 8001 --directory site`.

## API (`/api/v1`, GET only)
| Endpoint | Returns |
|---|---|
| `/health` | app status, data-validation result per grid and OSM file, weather cache state, mode; no paths or secrets |
| `/cities` | city configuration and grids (`data/cities.json`) |
| `/manifest` | dataset records and per-city layer status (`data/manifest.json`) |
| `/cities/{id}/grid` | validated 300 m grid: WorldCover fractions, Landsat LST and Sentinel-2 NDVI where processed, with layer metadata |
| `/cities/{id}/osm` | dated, tag-filtered OpenStreetMap snapshot |
| `/cities/{id}/weather` | Open-Meteo forecast via the cache: `status` (fresh, stale or unavailable), `fetched_at`, `age_s`, `source`, `data` |
| `/weather/compare` | all cities in one cached Open-Meteo request |

Errors are JSON, `{"error": {"code", "message"}}`, with no stack traces. Interactive docs are at `/api/docs` in development only.

## Tests and checks
```powershell
.venv\Scripts\python -m pip install -r requirements-dev.txt
.venv\Scripts\python -m pytest -q tests
.venv\Scripts\python -m backend.validate
```
The browser also runs `selfcheck()` on every load (open the console). It checks that weights sum to 1, scores lie in [0,1], missing inputs give no score, sample data appears only in demo mode, and the proxy is used only without LST.

## Files
| Path | What |
|---|---|
| `backend/` | `main.py` (API, headers, rate limit), `data.py` (validation), `weather.py` (cache and proxy), `config.py`, `validate.py` |
| `web/` | `index.html`, `style.css`, `app.js` (map, scores, cities, weather), `planner.js` (Site Planner), `vendor/` |
| `data/cities.json` | 12 cities: OSM centre point, municipality, region, grid area, OSM area |
| `data/grid/<area>.json` | 300 m cells: WorldCover 2021 fractions; Landsat LST and Sentinel-2 NDVI 2024 where processed |
| `data/osm/<area>.json` | dated Overpass snapshots (© OpenStreetMap contributors, ODbL), tags limited to names and feature types |
| `data/manifest.json`, `DATA.md` | dataset records, source evaluation, per-city status |
| `docs/img/` | screenshots used in this README |
| `scripts/` | offline ingestion and processing (never run by the server) |
| `METHODOLOGY.md`, `SECURITY.md` | method and limitations; threat model and review |

## Refresh data (reproducible, offline from the server)
```powershell
python scripts/fetch_osm.py pokhara              # OSM snapshot (standard library; polite: 1 request per area, mirrors, retries)
python scripts/fetch_osm.py --sanitize           # re-apply the OSM tag allow-list to existing snapshots
.venv\Scripts\python -m pip install -r requirements-processing.txt
.venv\Scripts\python scripts/build_landcover.py pokhara    # ESA WorldCover 2021 (public COGs on AWS)
.venv\Scripts\python scripts/build_satellite.py pokhara    # Landsat C2 L2 LST + Sentinel-2 NDVI (Planetary Computer, anonymous)
python scripts/build_manifest.py                 # per-city status in data/manifest.json
.venv\Scripts\python -m backend.validate         # must print OK before publishing
```
Restart the server after a refresh: grids are validated at startup, and an invalid grid is not served.

## Add a city
1. Add its OSM `place=city` node to `data/cities.json`, plus a grid (`dlat` 0.0027, `dlon` 0.0027/cos(lat), centred on the node).
2. Run the refresh commands above for the new id.
3. Restart the server. Layers that were not processed show as unavailable; nothing is borrowed from another city.
