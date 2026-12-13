"""Open-Meteo forecast proxy with a SQLite cache.

Only fixed, allow-listed Open-Meteo URLs are requested; coordinates come from data/cities.json, never from the client.
Fresh for TTL seconds; on upstream failure the last good response is returned as "stale" with its age;
with no cache the status is "unavailable" and no values are returned. Nothing is ever invented."""
import json, sqlite3, threading, time
from datetime import datetime, timezone

import httpx

from . import data
from .config import settings

UPSTREAM = "https://api.open-meteo.com/v1/forecast"  # the only host the backend contacts at request time
VARS = "temperature_2m,relative_humidity_2m,apparent_temperature,wind_speed_10m,wind_direction_10m,cloud_cover,precipitation,rain,weather_code"
MAX_BYTES = 2_000_000
_lock = threading.Lock()
_city_locks: dict[str, threading.Lock] = {}
_upstream_calls: list[float] = []
status = {"last_ok": None, "last_error": None, "last_error_at": None}


def _db():
    settings.cache_db.parent.mkdir(parents=True, exist_ok=True)
    con = sqlite3.connect(settings.cache_db, timeout=5)
    con.execute("CREATE TABLE IF NOT EXISTS weather_cache (key TEXT PRIMARY KEY, fetched_at REAL NOT NULL, payload TEXT NOT NULL)")
    return con


def _get_cached(key):
    with _db() as con:
        row = con.execute("SELECT fetched_at, payload FROM weather_cache WHERE key = ?", (key,)).fetchone()
    return (row[0], json.loads(row[1])) if row else None


def _put_cached(key, payload):
    with _db() as con:
        con.execute("INSERT OR REPLACE INTO weather_cache (key, fetched_at, payload) VALUES (?, ?, ?)", (key, time.time(), json.dumps(payload)))


def cache_entries() -> int:
    try:
        with _db() as con:
            return con.execute("SELECT COUNT(*) FROM weather_cache").fetchone()[0]
    except sqlite3.Error:
        return 0


def _allow_upstream() -> bool:
    """Global outbound budget (Open-Meteo fair use): at most UPSTREAM_PER_MIN calls per rolling minute."""
    now = time.time()
    with _lock:
        _upstream_calls[:] = [t for t in _upstream_calls if now - t < 60]
        if len(_upstream_calls) >= settings.upstream_per_min:
            return False
        _upstream_calls.append(now)
        return True


def _fetch(params: dict) -> dict:
    if settings.offline:
        raise RuntimeError("offline mode")
    if not _allow_upstream():
        raise RuntimeError("outbound rate budget reached")
    last = None
    for attempt in range(2):  # one bounded retry
        try:
            with httpx.Client(timeout=httpx.Timeout(10.0, connect=5.0), follow_redirects=False,
                              headers={"User-Agent": "watchout-prototype/0.3"}) as cl:
                with cl.stream("GET", UPSTREAM, params=params) as r:
                    if r.status_code != 200:
                        raise RuntimeError(f"upstream HTTP {r.status_code}")
                    body = b""
                    for chunk in r.iter_bytes():
                        body += chunk
                        if len(body) > MAX_BYTES:
                            raise RuntimeError("upstream response too large")
            j = json.loads(body)
            status.update(last_ok=_iso(time.time()))
            return j
        except (httpx.HTTPError, RuntimeError, ValueError) as e:
            last = e
            if isinstance(e, RuntimeError) and "rate" in str(e):
                break
            time.sleep(0.8 * (attempt + 1))
    status.update(last_error=type(last).__name__ if not isinstance(last, RuntimeError) else str(last), last_error_at=_iso(time.time()))
    raise RuntimeError(str(last))


def _iso(t):
    return datetime.fromtimestamp(t, timezone.utc).isoformat(timespec="seconds")


def _cached_or_fetch(key: str, params: dict, ttl: int, validate) -> dict:
    lock = _city_locks.setdefault(key, threading.Lock())
    with lock:  # one upstream call per key at a time (no stampede)
        cached = _get_cached(key)
        now = time.time()
        if cached and now - cached[0] < ttl:
            return _wrap("fresh", cached)
        try:
            j = _fetch(params)
            validate(j)
            _put_cached(key, j)
            return _wrap("fresh", (time.time(), j))
        except Exception as e:  # noqa: BLE001 - any upstream/validation failure degrades to stale/unavailable
            reason = str(e) if str(e) in ("offline mode", "outbound rate budget reached") else "forecast provider unreachable or returned an unexpected response"
            if cached:
                return _wrap("stale", cached, reason)
            return {"status": "unavailable", "reason": reason, "data": None, "fetched_at": None, "age_s": None, **_source()}


def _source():
    return {"source": "Open-Meteo forecast API (best-match model)", "license": "CC BY 4.0", "attribution": "Weather data by Open-Meteo.com", "type": "forecast model"}


def _wrap(state, cached, reason=None):
    t, j = cached
    out = {"status": state, "fetched_at": _iso(t), "age_s": int(time.time() - t), "data": j, **_source()}
    if reason:
        out["reason"] = reason
    return out


def _check_single(j):
    if not isinstance(j, dict) or "current" not in j or "hourly" not in j or "time" not in j["hourly"]:
        raise ValueError("unexpected forecast shape")


def city_forecast(c: dict) -> dict:
    params = {"latitude": c["lat"], "longitude": c["lon"], "current": VARS, "hourly": VARS + ",precipitation_probability,cape",
              "timezone": "Asia/Kathmandu", "past_days": 7, "forecast_days": 3}
    return _cached_or_fetch(f"city:{c['id']}", params, settings.weather_ttl, _check_single)


def compare() -> dict:
    cs = data.cities()["cities"]
    params = {"latitude": ",".join(str(c["lat"]) for c in cs), "longitude": ",".join(str(c["lon"]) for c in cs),
              "current": "temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,precipitation",
              "daily": "temperature_2m_max,temperature_2m_min,precipitation_probability_max", "forecast_days": 1, "timezone": "Asia/Kathmandu"}

    def check(j):
        if not isinstance(j, list) or len(j) != len(cs) or not all("current" in x for x in j):
            raise ValueError("unexpected comparison shape")
    out = _cached_or_fetch("compare:" + ",".join(c["id"] for c in cs), params, settings.compare_ttl, check)
    if out["data"] is not None:
        out["data"] = [{"city": c["id"], **x} for c, x in zip(cs, out["data"])]
    return out
