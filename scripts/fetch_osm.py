"""Fetch dated OpenStreetMap snapshots for Watchout city areas.

Usage:  python scripts/fetch_osm.py                 # every grid area in data/cities.json without a snapshot
        python scripts/fetch_osm.py pokhara dharan  # specific grid/area ids (re-fetches)
        python scripts/fetch_osm.py --sanitize      # re-apply the tag allow-list to existing snapshots (no network)
Writes: data/osm/<area>.json (raw Overpass JSON + fetch metadata; (c) OpenStreetMap contributors, ODbL 1.0)
        and records each file in data/manifest.json -> "files".

One Overpass request per area, retried across mirrors, with a pause between areas (Overpass fair use).
Keep the query in sync with OSM_QUERY in app.js.
"""
import json, sys, time, urllib.parse, urllib.request
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MARGIN = 0.01  # degrees (~1 km) around the grid, so nearby place names are available
MIRRORS = [
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
    "https://overpass-api.de/api/interpreter",
]


# Only tags the app uses are published. Contact details, addresses, phone numbers etc. are dropped even though
# they are public in OSM: Watchout does not need them and should not redistribute them.
KEEP_TAGS = {"name", "name:en", "name:ne", "amenity", "leisure", "landuse", "place", "boundary", "admin_level", "access", "type"}


def sanitize(j):
    for e in j.get("elements", []):
        if "tags" in e:
            e["tags"] = {k: v for k, v in e["tags"].items() if k in KEEP_TAGS}
    j["sanitized"] = "tags limited to: " + ", ".join(sorted(KEEP_TAGS))
    return j


def query(bbox):
    return f"""[out:json][timeout:120];
(
  rel["boundary"="administrative"]["admin_level"~"^(7|9)$"]({bbox});
  nwr["leisure"~"^(park|playground|garden)$"]({bbox});
  nwr["landuse"~"^(grass|forest|recreation_ground|village_green)$"]({bbox});
  nwr["amenity"~"^(school|college|university|hospital|kindergarten)$"]({bbox});
  node["place"~"^(suburb|neighbourhood|quarter|locality|square)$"]({bbox});
);
out geom;"""


def fetch(url, q):
    req = urllib.request.Request(url, data=urllib.parse.urlencode({"data": q}).encode(),
                                 headers={"User-Agent": "watchout-hackathon-prototype/0.2"})
    with urllib.request.urlopen(req, timeout=180) as r:
        j = json.loads(r.read().decode("utf-8"))  # HTML error pages raise here
    if j.get("error") or "elements" not in j or ("remark" in j and "error" in j["remark"].lower()):
        raise RuntimeError(j.get("error") or j.get("remark") or "bad response")
    return j


def record(path, entry):
    mf = ROOT / "data" / "manifest.json"
    m = json.loads(mf.read_text(encoding="utf-8")) if mf.exists() else {}
    m.setdefault("files", {})[path] = entry
    mf.write_text(json.dumps(m, indent=1, ensure_ascii=False), encoding="utf-8")


def snapshot(area, g):
    bbox = f"{g['s'] - MARGIN:.4f},{g['w'] - MARGIN:.4f},{g['s'] + g['rows'] * g['dlat'] + MARGIN:.4f},{g['w'] + g['cols'] * g['dlon'] + MARGIN:.4f}"
    q = query(bbox)
    for attempt in range(3):
        for url in MIRRORS:
            try:
                j = fetch(url, q)
            except Exception as e:  # noqa: BLE001 - report and try the next mirror
                print(f"  {area}: {url}: {str(e)[:100]}", file=sys.stderr)
                continue
            sanitize(j)
            j.update(fetched=datetime.now(timezone.utc).strftime("%Y-%m-%d"), source_url=url, query=q, bbox=bbox)
            rel = f"data/osm/{area}.json"
            out = ROOT / rel
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_text(json.dumps(j, ensure_ascii=False), encoding="utf-8")
            record(rel, {"dataset": "osm-overpass", "area": area, "retrieved": j["fetched"], "bbox_s_w_n_e": bbox,
                         "elements": len(j["elements"]), "osm_base": j.get("osm3s", {}).get("timestamp_osm_base"),
                         "source_url": url, "kib": out.stat().st_size // 1024})
            print(f"{area}: wrote {rel} ({len(j['elements'])} elements, {out.stat().st_size // 1024} KiB)")
            return True
        time.sleep(15)
    print(f"{area}: all Overpass mirrors failed; no snapshot written.", file=sys.stderr)
    return False


def main(ids):
    if ids == ["--sanitize"]:
        for f in sorted((ROOT / "data" / "osm").glob("*.json")):
            j = sanitize(json.loads(f.read_text(encoding="utf-8")))
            f.write_text(json.dumps(j, ensure_ascii=False), encoding="utf-8")
            print(f"sanitized {f.name} ({f.stat().st_size // 1024} KiB)")
        return 0
    cfg = json.loads((ROOT / "data" / "cities.json").read_text(encoding="utf-8"))
    areas = ids or [a for a in cfg["grids"] if not (ROOT / "data" / "osm" / f"{a}.json").exists()]
    ok = True
    for i, a in enumerate(areas):
        if a not in cfg["grids"]:
            print(f"unknown area {a}", file=sys.stderr); ok = False; continue
        if i:
            time.sleep(10)  # be polite to shared Overpass servers
        ok &= snapshot(a, cfg["grids"][a])
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
