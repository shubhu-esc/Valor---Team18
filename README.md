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
