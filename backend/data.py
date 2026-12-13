"""Loading and validation of the bundled, published datasets (read-only at request time).

Validation runs at startup and via `python -m backend.validate`. A dataset that fails validation is not served;
missing values must be JSON null (never 0, NaN or strings)."""
import json, math, re
from functools import lru_cache
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
ID_RE = re.compile(r"^[a-z][a-z0-9-]{0,39}$")
RANGES = {"built_frac": (0, 1), "veg_frac": (0, 1), "tree_frac": (0, 1), "water_frac": (0, 1), "valid_frac": (0, 1),
          "lst": (-30, 80), "ndvi": (-1, 1), "lst_n": (0, 500), "ndvi_n": (0, 500)}


def _read(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


@lru_cache(maxsize=1)
def cities():
    return _read(DATA / "cities.json")


@lru_cache(maxsize=1)
def manifest():
    return _read(DATA / "manifest.json")


def city(city_id: str):
    """Look up a city by id from the config only (ids are never used to build paths directly)."""
    if not ID_RE.match(city_id or ""):
        return None
    return next((c for c in cities()["cities"] if c["id"] == city_id), None)


def grid_path(c) -> Path:
    return DATA / "grid" / f"{c['grid']}.json"


def osm_path(c) -> Path:
    return DATA / "osm" / f"{c['osm']}.json"


@lru_cache(maxsize=32)
def grid(area: str):
    return _read(DATA / "grid" / f"{area}.json")


def validate_grid(area: str, g: dict, spec: dict) -> list[str]:
    issues = []
    n = spec["rows"] * spec["cols"]
    if len(g.get("cells", [])) != n:
        issues.append(f"{area}: expected {n} cells, found {len(g.get('cells', []))}")
    ids = set()
    for c in g.get("cells", []):
        cid = c.get("id")
        if not isinstance(cid, str) or not re.match(r"^\d+_\d+$", cid) or cid in ids:
            issues.append(f"{area}: bad or duplicate cell id {cid!r}"); break
        ids.add(cid)
        for k, (lo, hi) in RANGES.items():
            v = c.get(k)
            if v is None:
                continue
            if not isinstance(v, (int, float)) or isinstance(v, bool) or not math.isfinite(v) or not (lo <= v <= hi):
                issues.append(f"{area}: cell {cid} {k}={v!r} out of range [{lo},{hi}]"); break
    for k, meta in g.get("layers", {}).items():
        for f in ("source", "date", "resolution", "license"):
            if not meta.get(f):
                issues.append(f"{area}: layer {k} missing metadata '{f}'")
    return issues


def validate_all() -> dict:
    """Returns {"ok": bool, "issues": [...], "grids": {...}, "osm": {...}} without exposing filesystem paths."""
    issues, grids, osm = [], {}, {}
    cfg = cities()
    for gid, spec in cfg["grids"].items():
        if not ID_RE.match(gid):
            issues.append(f"bad grid id {gid!r}"); continue
        p = DATA / "grid" / f"{gid}.json"
        if not p.exists():
            grids[gid] = "missing"; continue
        try:
            gi = validate_grid(gid, grid(gid), spec)
        except (ValueError, OSError) as e:
            gi = [f"{gid}: unreadable ({type(e).__name__})"]
        grids[gid] = "ok" if not gi else "invalid"
        issues += gi
        op = DATA / "osm" / f"{gid}.json"
        osm[gid] = "ok" if op.exists() else "missing"
    for c in cfg["cities"]:
        if not ID_RE.match(c["id"]):
            issues.append(f"bad city id {c['id']!r}")
        if c["grid"] not in cfg["grids"]:
            issues.append(f"{c['id']}: unknown grid {c['grid']}")
        if not (26 <= c["lat"] <= 31 and 80 <= c["lon"] <= 89):
            issues.append(f"{c['id']}: coordinates outside Nepal bounds")
    return {"ok": not issues, "issues": issues, "grids": grids, "osm": osm}
