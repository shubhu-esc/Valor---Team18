"""Watchout backend: read-only versioned API + the static frontend.

Run:  .venv\\Scripts\\python -m uvicorn backend.main:app --port 8000
Data ingestion/processing lives in scripts/ and never runs inside a request handler."""
import time
from collections import defaultdict, deque
from datetime import datetime, timezone

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.exceptions import HTTPException as StarletteHTTPException

from . import data, weather
from .config import ROOT, settings

VERSION = "0.3.0"
STARTED = time.time()
CHECKS = data.validate_all()  # validate published data once at startup; invalid grids are not served

app = FastAPI(title="Watchout API", version=VERSION,
              docs_url=None if settings.production else "/api/docs", redoc_url=None,
              openapi_url=None if settings.production else "/api/openapi.json")
app.add_middleware(GZipMiddleware, minimum_size=1024)
app.add_middleware(CORSMiddleware, allow_origins=list(settings.allowed_origins), allow_methods=["GET"],
                   allow_headers=[], allow_credentials=False, max_age=600)

CSP = ("default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
       "img-src 'self' data: https://tile.openstreetmap.org; connect-src 'self'; font-src 'self'; "
       "object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
_hits: dict[str, deque] = defaultdict(deque)


def error(status: int, code: str, message: str):
    return JSONResponse({"error": {"code": code, "message": message}}, status_code=status)


@app.middleware("http")
async def guard(request: Request, call_next):
    if request.method not in ("GET", "HEAD", "OPTIONS"):
        return error(405, "method_not_allowed", "This API is read-only.")
    if len(str(request.url)) > 2048:
        return error(414, "uri_too_long", "Request URL too long.")
    if request.url.path.startswith("/api/"):  # simple per-client sliding-window limit (in-memory, single process)
        ip = request.client.host if request.client else "unknown"
        if len(_hits) > 10000:  # shortcut: bounded memory by forgetting all clients; use a shared store (Redis) for multi-process deploys
            _hits.clear()
        q, now = _hits[ip], time.time()
        while q and now - q[0] > 60:
            q.popleft()
        if len(q) >= settings.client_per_min:
            return error(429, "rate_limited", "Too many requests; try again in a minute.")
        q.append(now)
    try:
        resp = await call_next(request)
    except Exception:  # noqa: BLE001 - never leak tracebacks or paths
        resp = error(500, "internal_error", "Unexpected server error.")
    h = resp.headers
    h["X-Content-Type-Options"] = "nosniff"
    h["Referrer-Policy"] = "strict-origin-when-cross-origin"  # OSM tile policy requires a Referer; only the origin is sent cross-site
    h["X-Frame-Options"] = "DENY"
    h["Permissions-Policy"] = "geolocation=(), camera=(), microphone=()"
    h["Content-Security-Policy"] = CSP
    h["Cross-Origin-Opener-Policy"] = "same-origin"
    if settings.production:
        h["Strict-Transport-Security"] = "max-age=31536000"
    if request.url.path.startswith("/api/") and "cache-control" not in h:
        h["Cache-Control"] = "no-store"
    return resp


@app.exception_handler(StarletteHTTPException)
async def http_exc(_, exc):
    return error(exc.status_code, "not_found" if exc.status_code == 404 else "http_error", "Not found." if exc.status_code == 404 else "Request failed.")


@app.exception_handler(RequestValidationError)
async def bad_req(_, __):
    return error(422, "invalid_request", "Invalid request parameters.")


def _city_or_404(city_id: str):
    c = data.city(city_id)
    return c, (None if c else error(404, "unknown_city", "Unknown city id."))


def _static_json(path, max_age=3600):
    # Bundled, versioned-by-date files: cacheable; ETag/Last-Modified handled by FileResponse
    return FileResponse(path, media_type="application/json", headers={"Cache-Control": f"public, max-age={max_age}"})


@app.get("/api/v1/health")
def health():
    wx = weather.status
    return {
        "status": "ok" if CHECKS["ok"] else "degraded",
        "version": VERSION, "time": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "uptime_s": int(time.time() - STARTED), "mode": "offline" if settings.offline else "online",
        "data_checks": {"ok": CHECKS["ok"], "issues": len(CHECKS["issues"]), "grids": CHECKS["grids"], "osm": CHECKS["osm"]},
        "sources": {
            "open_meteo": {"last_ok": wx["last_ok"], "last_error_at": wx["last_error_at"], "cached_responses": weather.cache_entries(),
                           "ttl_s": settings.weather_ttl},
            "landsat_lst": "bundled processed grids", "sentinel2_ndvi": "bundled processed grids",
            "esa_worldcover": "bundled processed grids", "osm": "bundled dated snapshots",
            "dhm_stations": "not connected (formal data request required)",
        },
    }


@app.get("/api/v1/cities")
def cities():
    return data.cities()


@app.get("/api/v1/manifest")
def manifest():
    return data.manifest()


@app.get("/api/v1/cities/{city_id}/grid")
def city_grid(city_id: str):
    c, err = _city_or_404(city_id)
    if err:
        return err
    if CHECKS["grids"].get(c["grid"]) != "ok":
        return error(404, "grid_unavailable", "No validated grid data for this city.")
    return _static_json(data.grid_path(c))


@app.get("/api/v1/cities/{city_id}/osm")
def city_osm(city_id: str):
    c, err = _city_or_404(city_id)
    if err:
        return err
    p = data.osm_path(c)
    if not p.exists():
        return error(404, "osm_unavailable", "No OpenStreetMap snapshot for this city.")
    return _static_json(p)


@app.get("/api/v1/cities/{city_id}/weather")
def city_weather(city_id: str):
    c, err = _city_or_404(city_id)
    if err:
        return err
    return {"city": c["id"], "lat": c["lat"], "lon": c["lon"], **weather.city_forecast(c)}


@app.get("/api/v1/weather/compare")
def weather_compare():
    return weather.compare()


@app.get("/api/{rest:path}")
def api_404(rest: str):
    return error(404, "not_found", "Unknown API endpoint.")


# Frontend: only the web/ folder is public (data and scripts are reached through the API only).
app.mount("/", StaticFiles(directory=ROOT / "web", html=True), name="web")
