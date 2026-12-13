"""Refresh data/manifest.json dataset records and the per-city layer status from the files actually present.

Usage:  python scripts/build_manifest.py
No network. Run after fetch_osm.py / build_landcover.py / build_satellite.py. A city's status is derived only from its
own configured grid/OSM area; nothing is inherited from another city."""
import json
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "data"

DATASETS = {
    "landsat-c2-l2-lst": {
        "provider": "USGS (Landsat 8/9), accessed via Microsoft Planetary Computer STAC (anonymous, no key)",
        "name": "Landsat Collection 2 Level 2 surface temperature (ST_B10)",
        "type": "satellite-derived", "status": "connected — processed offline into bundled grids (see cities)",
        "observation_date": "2024-03-01 to 2024-05-31 (pre-monsoon); scene list per grid in data/grid/<area>.json",
        "acquisition_time": "~10:30 Nepal time (04:45 UTC overpass)",
        "resolution": "100 m native thermal (delivered resampled to 30 m); aggregated to 300 m cell mean",
        "processing": "QA_PIXEL bits 0–4 masked (fill, dilated cloud, cirrus, cloud, cloud shadow); DN·0.00341802 + 149.0 K − 273.15; "
                      "cell value per scene only where ≥50% of pixels are clear; composite = per-cell median across scenes",
        "units": "°C (land surface, not air)", "crs": "source UTM (EPSG:326xx); output cells in EPSG:4326",
        "license": "Public domain (USGS); courtesy of the U.S. Geological Survey",
        "url": "https://planetarycomputer.microsoft.com/dataset/landsat-c2-l2",
        "caveats": "Surface ≠ air temperature; morning overpass, not afternoon peak; one season; elevation differs between cities",
        "script": "scripts/build_satellite.py",
    },
    "sentinel-2-ndvi": {
        "provider": "Copernicus Sentinel-2 L2A, accessed via Microsoft Planetary Computer STAC (anonymous, no key)",
        "name": "Sentinel-2 L2A NDVI from B04/B08 with SCL mask",
        "type": "satellite-derived", "status": "connected — processed offline into bundled grids (see cities)",
        "observation_date": "2024-03-01 to 2024-05-31 (pre-monsoon), ≤8 least-cloudy scenes",
        "resolution": "10 m; aggregated to 300 m cell mean",
        "processing": "SCL classes 4/5/6 kept (vegetation, bare, water); BOA offset −1000 for baseline ≥04.00; "
                      "NDVI=(B08−B04)/(B08+B04); per-scene cell mean where ≥50% clear; per-cell median across scenes",
        "units": "unitless (−1..1)", "license": "Copernicus Sentinel data terms (free and open); contains modified Copernicus Sentinel data 2024",
        "url": "https://planetarycomputer.microsoft.com/dataset/sentinel-2-l2a", "script": "scripts/build_satellite.py",
    },
}


def main():
    m = json.loads((DATA / "manifest.json").read_text(encoding="utf-8"))
    cfg = json.loads((DATA / "cities.json").read_text(encoding="utf-8"))
    for k, v in DATASETS.items():
        m["datasets"][k] = v
    ow = m["datasets"].get("open-meteo-forecast", {})
    ow.update(status="connected live through the Watchout backend (GET /api/v1/cities/{id}/weather); SQLite cache, "
                     "15 min TTL, stale copy served with its age if the provider fails",
              provider="Open-Meteo (api.open-meteo.com, fixed URL, no key)")
    m["datasets"]["open-meteo-forecast"] = ow
    m["cities"] = {}
    for c in cfg["cities"]:
        gpath, opath = DATA / "grid" / f"{c['grid']}.json", DATA / "osm" / f"{c['osm']}.json"
        g = json.loads(gpath.read_text(encoding="utf-8")) if gpath.exists() else None
        lay = (g or {}).get("layers", {})
        st = lambda k: {"status": "available", "date": lay[k]["date"], "type": lay[k].get("type", "satellite")} if k in lay \
            else {"status": "unavailable"}
        osm = json.loads(opath.read_text(encoding="utf-8")) if opath.exists() else None
        m["cities"][c["id"]] = {
            "grid_area": c["grid"], "osm_area": c["osm"],
            "land_cover": st("veg_frac"), "surface_temperature": st("lst"), "ndvi": st("ndvi"),
            "heat_layer": "relative heat-risk index (uses Landsat LST)" if "lst" in lay
                          else "relative heat-risk PROXY from land cover (no temperature data)",
            "osm": {"status": "available", "date": osm.get("fetched")} if osm else {"status": "unavailable"},
            "weather": {"status": "live via backend", "type": "forecast model"},
            "stations": {"status": "unavailable", "reason": "DHM data by formal request only; no KMC feed found"},
        }
    m["generated"] = date.today().isoformat()
    (DATA / "manifest.json").write_text(json.dumps(m, ensure_ascii=False, indent=1), encoding="utf-8")
    rows = ["| City | Grid area | Land cover | Surface temp. (Landsat) | NDVI (Sentinel-2) | Heat layer | OSM snapshot | Weather | Stations |",
            "|---|---|---|---|---|---|---|---|---|"]
    name = {c["id"]: c["name"] for c in cfg["cities"]}
    for cid, v in m["cities"].items():
        d = lambda x: x.get("date", "—") if x["status"] == "available" else "**unavailable**"
        rows.append(f"| {name[cid]} | {v['grid_area']} | {d(v['land_cover'])} | {d(v['surface_temperature'])} | {d(v['ndvi'])} | "
                    f"{'index (LST)' if 'index' in v['heat_layer'] else '**proxy**'} | {d(v['osm'])} | forecast model | unavailable |")
    md = (ROOT / "DATA.md").read_text(encoding="utf-8")
    i, j = md.index("<!-- cities:start -->"), md.index("<!-- cities:end -->")
    md = md[:i] + "<!-- cities:start -->\n" + "\n".join(rows) + "\n" + md[j:]
    (ROOT / "DATA.md").write_text(md, encoding="utf-8")
    for cid, v in m["cities"].items():
        print(f"{cid:11} LST {v['surface_temperature']['status']:11} NDVI {v['ndvi']['status']:11} OSM {v['osm']['status']}")


if __name__ == "__main__":
    main()
