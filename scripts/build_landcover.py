"""Aggregate ESA WorldCover 2021 (10 m, v200) land-cover classes onto each Watchout 300 m grid.

Setup (once; processing-only dependency, the web app does not need it):
    python -m venv .venv
    .venv\\Scripts\\python -m pip install rasterio numpy        # Windows  (macOS/Linux: .venv/bin/python)
Usage:
    .venv\\Scripts\\python scripts/build_landcover.py            # all grid areas in data/cities.json
    .venv\\Scripts\\python scripts/build_landcover.py pokhara    # specific areas
Writes data/grid/<area>.json and records it in data/manifest.json -> "files".

Source: ESA WorldCover 10 m 2021 v200, public Cloud-Optimised GeoTIFF tiles on AWS (only the needed window is read).
Licence: CC BY 4.0 — "© ESA WorldCover project 2021 / Contains modified Copernicus Sentinel data (2021) processed by ESA WorldCover consortium".
Method: every 10 m pixel is assigned to the 300 m cell containing its centre; per cell we report class fractions over valid (non-zero) pixels.
No resampling to finer than the source; the 300 m value is a fraction of ~900 real 10 m pixels.
"""
import json, math, os, sys
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import rasterio
from rasterio.windows import from_bounds

ROOT = Path(__file__).resolve().parent.parent
os.environ.setdefault("GDAL_DISABLE_READDIR_ON_OPEN", "EMPTY_DIR")
os.environ.setdefault("CPL_VSIL_CURL_ALLOWED_EXTENSIONS", ".tif")
TILE_URL = "https://esa-worldcover.s3.eu-central-1.amazonaws.com/v200/2021/map/ESA_WorldCover_10m_2021_v200_{}_Map.tif"
VEG = [10, 20, 30, 40, 90, 95, 100]  # tree, shrub, grass, cropland, herbaceous wetland, mangroves, moss/lichen
LAYER_BASE = {"source": "ESA WorldCover 10 m 2021 v200", "date": "2021 (product year)", "type": "satellite",
              "resolution": "10 m source → fraction of ~900 pixels per 300 m cell", "units": "fraction 0–1",
              "license": "CC BY 4.0", "attribution": "© ESA WorldCover project 2021 / Contains modified Copernicus Sentinel data (2021) processed by ESA WorldCover consortium"}


def tiles_for(s, w, n, e):
    out = []
    for la in range(math.floor(s / 3) * 3, math.floor(n / 3) * 3 + 1, 3):
        for lo in range(math.floor(w / 3) * 3, math.floor(e / 3) * 3 + 1, 3):
            out.append(f"{'N' if la >= 0 else 'S'}{abs(la):02d}{'E' if lo >= 0 else 'W'}{abs(lo):03d}")
    return out


def build(area, g):
    s, w = g["s"], g["w"]
    n, e = s + g["rows"] * g["dlat"], w + g["cols"] * g["dlon"]
    ncell = g["rows"] * g["cols"]
    counts = np.zeros((ncell, 256), dtype=np.int64)
    tiles = tiles_for(s, w, n, e)
    for t in tiles:
        with rasterio.open("/vsicurl/" + TILE_URL.format(t)) as src:
            b = src.bounds
            bs, bw, bn, be = max(s, b.bottom), max(w, b.left), min(n, b.top), min(e, b.right)
            if bs >= bn or bw >= be:
                continue
            win = from_bounds(bw, bs, be, bn, src.transform).round_offsets().round_lengths()
            data = src.read(1, window=win)
            tr = src.window_transform(win)
        rows, cols = np.indices(data.shape)
        lon = tr.c + (cols + 0.5) * tr.a
        lat = tr.f + (rows + 0.5) * tr.e
        r = np.floor((lat - s) / g["dlat"]).astype(int)
        c = np.floor((lon - w) / g["dlon"]).astype(int)
        ok = (r >= 0) & (r < g["rows"]) & (c >= 0) & (c < g["cols"])
        idx = (r[ok] * g["cols"] + c[ok]) * 256 + data[ok].astype(int)
        counts += np.bincount(idx, minlength=ncell * 256).reshape(ncell, 256)
    expected = (g["dlat"] * 12000) * (g["dlon"] * 12000)  # WorldCover pixel = 1/12000 degree
    cells, valid_cells = [], 0
    for i in range(ncell):
        cnt = counts[i]
        valid = int(cnt[1:].sum())
        rec = {"id": f"{i // g['cols']}_{i % g['cols']}", "valid_frac": round(min(1.0, valid / expected), 3)}
        if valid:
            valid_cells += 1
            rec.update(built_frac=round(cnt[50] / valid, 3), veg_frac=round(cnt[VEG].sum() / valid, 3),
                       tree_frac=round(cnt[10] / valid, 3), water_frac=round(cnt[80] / valid, 3))
        else:  # no valid pixels: leave values out (unavailable), never 0
            rec.update(built_frac=None, veg_frac=None, tree_frac=None, water_frac=None)
        cells.append(rec)
    cov = f"{round(100 * valid_cells / ncell)}% of cells have valid pixels"
    layers = {
        "built_frac": {**LAYER_BASE, "label": "Built-up fraction", "class": "50 built-up", "coverage": cov},
        "veg_frac": {**LAYER_BASE, "label": "Vegetation cover", "class": "10 tree, 20 shrub, 30 grass, 40 cropland, 90/95 wetland, 100 moss", "coverage": cov},
        "tree_frac": {**LAYER_BASE, "label": "Tree cover", "class": "10 tree cover", "coverage": cov},
        "water_frac": {**LAYER_BASE, "label": "Water", "class": "80 permanent water", "coverage": cov},
    }
    built = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    rel = f"data/grid/{area}.json"
    out = ROOT / rel
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps({"area": area, "grid": g, "processed": built, "tiles": tiles, "layers": layers, "cells": cells},
                              separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    mf = ROOT / "data" / "manifest.json"
    m = json.loads(mf.read_text(encoding="utf-8")) if mf.exists() else {}
    m.setdefault("files", {})[rel] = {"dataset": "esa-worldcover-2021", "area": area, "processed": built, "tiles": tiles,
                                      "cells": ncell, "coverage": cov, "kib": out.stat().st_size // 1024}
    mf.write_text(json.dumps(m, indent=1, ensure_ascii=False), encoding="utf-8")
    print(f"{area}: {rel} ({cov}; tiles {', '.join(tiles)})")


def main(ids):
    cfg = json.loads((ROOT / "data" / "cities.json").read_text(encoding="utf-8"))
    for a in ids or list(cfg["grids"]):
        build(a, cfg["grids"][a])


if __name__ == "__main__":
    main(sys.argv[1:])
