import os
os.environ["WATCHOUT_OFFLINE"] = "1"  # tests never call upstream providers
os.environ["WATCHOUT_CACHE_DB"] = os.path.join(os.path.dirname(__file__), "..", "var", "test-cache.sqlite3")

from fastapi.testclient import TestClient  # noqa: E402
from backend import data  # noqa: E402
from backend.main import app  # noqa: E402

c = TestClient(app)


def test_health_has_no_paths_or_secrets():
    r = c.get("/api/v1/health")
    assert r.status_code == 200
    j = r.json()
    assert j["status"] == "ok" and j["mode"] == "offline"
    txt = r.text.lower()
    for bad in ("c:\\", "/users/", "users\\", "sqlite3", "traceback", "key="):
        assert bad not in txt


def test_cities_and_every_grid_valid():
    cities = c.get("/api/v1/cities").json()["cities"]
    assert len(cities) == 12
    for city in cities:
        r = c.get(f"/api/v1/cities/{city['id']}/grid")
        assert r.status_code == 200, city["id"]
        g = r.json()
        assert data.validate_grid(city["grid"], g, data.cities()["grids"][city["grid"]]) == []
        # no gap filled with 0: absent values stay null, never 0 for LST
        assert all(cell.get("lst") != 0 for cell in g["cells"])
        # cities never inherit another area's grid unless configured
        assert g["area"] == city["grid"]


def test_unknown_city_and_traversal():
    for bad in ("nowhere", "..%2F..%2Fbackend", "KATHMANDU", "a" * 60, "kathmandu;rm"):
        r = c.get(f"/api/v1/cities/{bad}/grid")
        assert r.status_code == 404
        assert r.json()["error"]["code"] in ("unknown_city", "not_found")
    assert c.get("/data/cities.json").status_code == 404  # data/ is only reachable via the API
    assert c.get("/backend/main.py").status_code == 404
    assert c.get("/.env.example").status_code == 404


def test_weather_offline_is_explicit():
    r = c.get("/api/v1/cities/pokhara/weather")
    assert r.status_code == 200
    j = r.json()
    assert j["status"] in ("unavailable", "stale", "fresh")
    if j["status"] == "unavailable":
        assert j["data"] is None and j["reason"]


def test_read_only_and_headers():
    assert c.post("/api/v1/health").status_code == 405
    r = c.get("/")
    assert r.status_code == 200
    h = r.headers
    assert "default-src 'self'" in h["content-security-policy"]
    assert h["x-content-type-options"] == "nosniff"
    assert h["x-frame-options"] == "DENY"


def test_cors_only_allowlisted():
    r = c.get("/api/v1/cities", headers={"Origin": "https://evil.example"})
    assert "access-control-allow-origin" not in r.headers
    r = c.get("/api/v1/cities", headers={"Origin": "http://localhost:8000"})
    assert r.headers.get("access-control-allow-origin") == "http://localhost:8000"


def test_unknown_api_is_json_404():
    r = c.get("/api/v1/nope")
    assert r.status_code == 404 and r.json()["error"]["code"] == "not_found"


def test_static_build(tmp_path):
    import json, subprocess, sys
    out = tmp_path / "site"
    subprocess.run([sys.executable, "scripts/build_static.py", str(out)], check=True, cwd=os.path.dirname(os.path.dirname(__file__)) or ".")
    html = (out / "index.html").read_text(encoding="utf-8")
    assert 'data-mode="static"' in html and "Content-Security-Policy" in html
    cities = json.loads((out / "api/v1/cities.json").read_text(encoding="utf-8"))["cities"]
    for c in cities:
        g = json.loads((out / f"api/v1/cities/{c['id']}/grid.json").read_text(encoding="utf-8"))
        assert g["area"] == c["grid"]
    assert not (out / "data").exists() and not (out / "backend").exists()
