"""Build real satellite layers for each Watchout 300 m grid:
  * Landsat 8/9 Collection 2 Level 2 surface temperature (ST_B10, "lwir11") -> lst (°C)
  * Sentinel-2 L2A NDVI from B04/B08 with the SCL scene-classification mask -> ndvi

Source access: Microsoft Planetary Computer STAC API (no account, no key; anonymous short-lived SAS tokens
from its documented token endpoint). Only the needed window of each Cloud-Optimised GeoTIFF is read.

Usage (processing-only dependencies, not needed by the web app):
    .venv\\Scripts\\python -m pip install -r requirements-processing.txt
    .venv\\Scripts\\python scripts/build_satellite.py                 # all grid areas
    .venv\\Scripts\\python scripts/build_satellite.py pokhara dharan  # some areas
Adds/overwrites the lst*/ndvi* fields and layers in data/grid/<area>.json; land-cover fields are untouched.

Method (identical for every city, so cities are comparable within the same season):
  season       SEASON below (pre-monsoon, hottest dry months; fewest clouds before the monsoon)
  Landsat      scenes with eo:cloud_cover < 60 over the grid; QA_PIXEL bits 0 fill, 1 dilated cloud, 2 cirrus,
               3 cloud, 4 cloud shadow -> masked; ST_B10 * 0.00341802 + 149.0 K - 273.15 -> °C (scale/offset from
               the STAC raster:bands metadata and USGS C2 L2 guide).
  Sentinel-2   up to S2_MAX lowest-cloud scenes with eo:cloud_cover < 30; SCL kept only for classes 4 (vegetation),
               5 (not vegetated), 6 (water); BOA offset -1000 applied for processing baseline >= 04.00;
               NDVI = (B08 - B04) / (B08 + B04).
  per scene    every pixel goes to the 300 m cell containing its centre; a cell is valid in that scene when >= 50 %
               of its pixels are valid; the scene value is the mean of valid pixels.
  composite    median of the valid per-scene cell values; *_n = number of scenes used. Cells with no valid scene stay null.
Effective resolution: Landsat thermal is acquired at 100 m (delivered resampled to 30 m), so a 300 m cell holds ~9
independent thermal measurements; it is NOT a 300 m (or finer) temperature measurement. Sentinel-2 red/NIR are 10 m.
"""
import json, os, sys, statistics, time, urllib.request
from datetime import datetime, timezone, timedelta
from pathlib import Path

import numpy as np
import rasterio
from rasterio.warp import transform as warp_transform, transform_bounds
from rasterio.windows import from_bounds
from rasterio.enums import Resampling

ROOT = Path(__file__).resolve().parent.parent
os.environ.setdefault("GDAL_DISABLE_READDIR_ON_OPEN", "EMPTY_DIR")
os.environ.setdefault("GDAL_HTTP_MAX_RETRY", "3")
os.environ.setdefault("GDAL_HTTP_RETRY_DELAY", "2")
STAC = "https://planetarycomputer.microsoft.com/api/stac/v1/search"
TOKEN = "https://planetarycomputer.microsoft.com/api/sas/v1/token/{}"
SEASON = "2024-03-01/2024-05-31"
S2_MAX = 8
NPT = timezone(timedelta(hours=5, minutes=45))
_tokens = {}


def http_json(url, body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, headers={"Content-Type": "application/json", "User-Agent": "watchout-prototype/0.3"})
    for i in range(3):
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                return json.loads(r.read().decode())
        except Exception as e:  # noqa: BLE001 - bounded retry, then re-raise
            if i == 2:
                raise
            print(f"  retry {url[:60]}: {e}", file=sys.stderr); time.sleep(3 * (i + 1))


def signed(href, collection):
    t = _tokens.get(collection)
    if not t or time.time() > t[1]:
        _tokens[collection] = (http_json(TOKEN.format(collection))["token"], time.time() + 15 * 60)  # refresh well before the anonymous SAS token expires
    return f"/vsicurl/{href}?{_tokens[collection][0]}"


def search(collection, bbox, query):
    j = http_json(STAC, {"collections": [collection], "bbox": bbox, "datetime": SEASON, "query": query, "limit": 100})
    return sorted(j["features"], key=lambda f: f["properties"]["eo:cloud_cover"])


class Binner:
    """Maps the pixels of a raster window to grid cells (cached per CRS/window)."""
    def __init__(self, g):
        self.g, self.cache = g, {}

    def window(self, src):
        g = self.g
        b = transform_bounds("EPSG:4326", src.crs, g["w"], g["s"], g["e"], g["n"], densify_pts=21)
        return from_bounds(*b, src.transform).round_offsets().round_lengths()

    def index(self, crs, tr, shape):
        key = (str(crs), tuple(tr)[:6], shape)
        if key not in self.cache:
            rows, cols = np.indices(shape)
            xs, ys = tr * (cols.ravel() + 0.5, rows.ravel() + 0.5)
            lon, lat = (np.asarray(a) for a in warp_transform(crs, "EPSG:4326", xs, ys))
            g = self.g
            r = np.floor((lat - g["s"]) / g["dlat"]).astype(int)
            c = np.floor((lon - g["w"]) / g["dlon"]).astype(int)
            ok = (r >= 0) & (r < g["rows"]) & (c >= 0) & (c < g["cols"])
            cell = np.where(ok, r * g["cols"] + c, -1)
            total = np.bincount(cell[ok], minlength=g["rows"] * g["cols"])
            self.cache[key] = (cell, ok, total)
        return self.cache[key]

    def cell_means(self, values, valid, crs, tr):
        cell, ok, total = self.index(crs, tr, values.shape)
        v, m = values.ravel(), valid.ravel() & ok
        n = self.g["rows"] * self.g["cols"]
        cnt = np.bincount(cell[m], minlength=n)
        s = np.bincount(cell[m], weights=v[m], minlength=n)
        with np.errstate(invalid="ignore", divide="ignore"):
            mean = s / cnt
        return np.where((total > 0) & (cnt >= 0.5 * total), mean, np.nan)


def lst_scene(f, binner):
    with rasterio.open(signed(f["assets"]["qa_pixel"]["href"], "landsat-c2-l2")) as q:
        win = binner.window(q); qa = q.read(1, window=win, boundless=True, fill_value=1); tr = q.window_transform(win); crs = q.crs
    with rasterio.open(signed(f["assets"]["lwir11"]["href"], "landsat-c2-l2")) as s:
        st = s.read(1, window=binner.window(s), boundless=True, fill_value=0)
    rb = f["assets"]["lwir11"].get("raster:bands", [{}])[0]
    scale, offset = rb.get("scale", 0.00341802), rb.get("offset", 149.0)
    bad = (qa & 0b11111) != 0  # bits 0-4: fill, dilated cloud, cirrus, cloud, cloud shadow
    valid = ~bad & (st > 0)
    celsius = st.astype("float64") * scale + offset - 273.15
    valid &= (celsius > -30) & (celsius < 80)  # physically implausible values are dropped, not clipped
    return binner.cell_means(celsius, valid, crs, tr), valid.mean()


def ndvi_scene(f, binner):
    with rasterio.open(signed(f["assets"]["B04"]["href"], "sentinel-2-l2a")) as r:
        win = binner.window(r); red = r.read(1, window=win, boundless=True, fill_value=0).astype("float64"); tr = r.window_transform(win); crs = r.crs
    with rasterio.open(signed(f["assets"]["B08"]["href"], "sentinel-2-l2a")) as n:
        nir = n.read(1, window=binner.window(n), boundless=True, fill_value=0).astype("float64")
    with rasterio.open(signed(f["assets"]["SCL"]["href"], "sentinel-2-l2a")) as c:
        scl = c.read(1, window=binner.window(c), boundless=True, fill_value=0, out_shape=red.shape, resampling=Resampling.nearest)
    nodata = (red == 0) | (nir == 0)
    if float(f["properties"].get("s2:processing_baseline", "0")) >= 4.0:  # BOA_ADD_OFFSET = -1000 since baseline 04.00
        red, nir = red - 1000, nir - 1000
    valid = ~nodata & np.isin(scl, [4, 5, 6]) & (red + nir > 0)
    with np.errstate(invalid="ignore", divide="ignore"):
        ndvi = (nir - red) / (nir + red)
    valid &= np.isfinite(ndvi) & (ndvi >= -1) & (ndvi <= 1)
    return binner.cell_means(ndvi, valid, crs, tr), valid.mean()


def composite(stack):
    a = np.array(stack)
    n = np.sum(~np.isnan(a), axis=0)
    with np.errstate(all="ignore"):
        med = np.nanmedian(a, axis=0) if len(a) else np.full(0, np.nan)
    return med, n


def build(area, g):
    g = {**g, "n": g["s"] + g["rows"] * g["dlat"], "e": g["w"] + g["cols"] * g["dlon"]}
    bbox = [g["w"], g["s"], g["e"], g["n"]]
    binner = Binner(g)
    out = {}
    # Landsat surface temperature
    ls = search("landsat-c2-l2", bbox, {"eo:cloud_cover": {"lt": 60}, "platform": {"in": ["landsat-8", "landsat-9"]}})
    stack, used = [], []
    for f in ls:
        vals, vfrac = lst_scene(f, binner)
        if np.isfinite(vals).any():
            stack.append(vals); dt = datetime.fromisoformat(f["properties"]["datetime"].replace("Z", "+00:00"))
            used.append({"id": f["id"], "date": dt.strftime("%Y-%m-%d"), "time_npt": dt.astimezone(NPT).strftime("%H:%M"),
                         "scene_cloud_pct": round(f["properties"]["eo:cloud_cover"], 1), "valid_px_pct": round(100 * float(vfrac), 1)})
        print(f"  {area} LST {f['id']}: {np.isfinite(vals).sum()} cells valid")
    out["lst"], out["lst_n"] = composite(stack) if stack else (np.full(g["rows"] * g["cols"], np.nan), np.zeros(g["rows"] * g["cols"], int))
    out["lst_scenes"] = used
    # Sentinel-2 NDVI
    s2 = search("sentinel-2-l2a", bbox, {"eo:cloud_cover": {"lt": 30}})[:S2_MAX]
    stack, used2 = [], []
    for f in s2:
        vals, vfrac = ndvi_scene(f, binner)
        if np.isfinite(vals).any():
            stack.append(vals); used2.append({"id": f["id"], "date": f["properties"]["datetime"][:10], "scene_cloud_pct": round(f["properties"]["eo:cloud_cover"], 1), "valid_px_pct": round(100 * float(vfrac), 1)})
        print(f"  {area} NDVI {f['id']}: {np.isfinite(vals).sum()} cells valid")
    out["ndvi"], out["ndvi_n"] = composite(stack) if stack else (np.full(g["rows"] * g["cols"], np.nan), np.zeros(g["rows"] * g["cols"], int))
    out["ndvi_scenes"] = used2
    return out


def main(ids):
    cfg = json.loads((ROOT / "data" / "cities.json").read_text(encoding="utf-8"))
    mf = ROOT / "data" / "manifest.json"
    for area in ids or list(cfg["grids"]):
        gpath = ROOT / "data" / "grid" / f"{area}.json"
        grid = json.loads(gpath.read_text(encoding="utf-8"))
        r = build(area, cfg["grids"][area])
        n = len(grid["cells"])
        for i, c in enumerate(grid["cells"]):
            c["lst"] = round(float(r["lst"][i]), 2) if np.isfinite(r["lst"][i]) else None
            c["lst_n"] = int(r["lst_n"][i])
            c["ndvi"] = round(float(r["ndvi"][i]), 3) if np.isfinite(r["ndvi"][i]) else None
            c["ndvi_n"] = int(r["ndvi_n"][i])
        cov = lambda k: round(100 * sum(c[k] is not None for c in grid["cells"]) / n)
        processed = datetime.now(timezone.utc).strftime("%Y-%m-%d")
        ls, s2 = r["lst_scenes"], r["ndvi_scenes"]
        if ls:
            grid["layers"]["lst"] = {
                "label": "Land-surface temperature", "units": "°C", "type": "satellite",
                "source": "Landsat 8/9 Collection 2 Level 2, ST_B10 (USGS), via Microsoft Planetary Computer",
                "date": f"{min(s['date'] for s in ls)} to {max(s['date'] for s in ls)} (pre-monsoon median, {len(ls)} scenes)",
                "acquisition_time": f"~{ls[0]['time_npt']} NPT (morning overpass)",
                "resolution": "100 m native thermal (delivered at 30 m) → 300 m cell mean; ~9 thermal pixels per cell",
                "quality": "QA_PIXEL fill/cloud/dilated cloud/cirrus/shadow masked; cell valid in a scene when ≥50% of pixels valid; median across scenes",
                "coverage": f"{cov('lst')}% of cells", "license": "Public domain (USGS Landsat)",
                "attribution": "Landsat-8/9 image courtesy of the U.S. Geological Survey", "scenes": ls, "processed": processed}
        else:
            grid["layers"].pop("lst", None)
        if s2:
            grid["layers"]["ndvi"] = {
                "label": "NDVI", "units": "index −1…1", "type": "satellite",
                "source": "Sentinel-2 L2A B04/B08 + SCL (Copernicus), via Microsoft Planetary Computer",
                "date": f"{min(s['date'] for s in s2)} to {max(s['date'] for s in s2)} (pre-monsoon median, {len(s2)} scenes)",
                "resolution": "10 m → 300 m cell mean", "quality": "SCL classes 4/5/6 kept (clouds, shadows, unclassified masked); BOA offset applied; median across scenes",
                "coverage": f"{cov('ndvi')}% of cells", "license": "Copernicus Sentinel data terms (free, full and open)",
                "attribution": "Contains modified Copernicus Sentinel data 2024", "scenes": s2, "processed": processed}
        else:
            grid["layers"].pop("ndvi", None)
        grid["satellite_processed"] = processed
        gpath.write_text(json.dumps(grid, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
        m = json.loads(mf.read_text(encoding="utf-8"))
        rec = m["files"].setdefault(f"data/grid/{area}.json", {})
        rec.update({"lst_scenes": len(ls), "lst_coverage": f"{cov('lst')}% of cells", "ndvi_scenes": len(s2), "ndvi_coverage": f"{cov('ndvi')}% of cells",
                    "satellite_processed": processed, "kib": gpath.stat().st_size // 1024})
        mf.write_text(json.dumps(m, indent=1, ensure_ascii=False), encoding="utf-8")
        print(f"{area}: LST {len(ls)} scenes, {cov('lst')}% cells; NDVI {len(s2)} scenes, {cov('ndvi')}% cells")


if __name__ == "__main__":
    main(sys.argv[1:])
