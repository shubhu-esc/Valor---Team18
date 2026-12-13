"""Build the static GitHub Pages version of Watchout into site/ (standard library only).

Usage:  python scripts/build_static.py [outdir]
Copies web/ and pre-renders every read-only API response as JSON (api/v1/...json). Only validated grids are
published; the build fails if any data check fails. Weather has no backend on Pages: the browser fetches the same
fixed Open-Meteo request itself (allowed by the page's Content-Security-Policy) and caches it locally."""
import json
import shutil
import sys
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from backend import data  # noqa: E402  (stdlib-only module; no web framework needed)

CSP = ("default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
       "img-src 'self' data: https://tile.openstreetmap.org; connect-src 'self' https://api.open-meteo.com; "
       "font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'")


def write(path: Path, obj):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")


def main(out: Path):
    checks = data.validate_all()
    if not checks["ok"]:
        for i in checks["issues"]:
            print("ISSUE:", i)
        sys.exit("data validation failed; nothing built")
    if out.exists():
        shutil.rmtree(out)
    shutil.copytree(ROOT / "web", out)
    html = (out / "index.html").read_text(encoding="utf-8")
    assert '<html lang="en">' in html and "<head>\n" in html
    html = html.replace('<html lang="en">', '<html lang="en" data-mode="static">', 1)
    html = html.replace("<head>\n", f'<head>\n<meta http-equiv="Content-Security-Policy" content="{CSP}">\n'
                                    '<meta name="referrer" content="strict-origin-when-cross-origin">\n', 1)
    (out / "index.html").write_text(html, encoding="utf-8")
    (out / ".nojekyll").write_text("", encoding="utf-8")

    api = out / "api" / "v1"
    cfg = data.cities()
    write(api / "cities.json", cfg)
    write(api / "manifest.json", data.manifest())
    for c in cfg["cities"]:
        d = api / "cities" / c["id"]
        d.mkdir(parents=True, exist_ok=True)
        if checks["grids"].get(c["grid"]) == "ok":
            shutil.copyfile(data.grid_path(c), d / "grid.json")
        if data.osm_path(c).exists():
            shutil.copyfile(data.osm_path(c), d / "osm.json")
    write(api / "health.json", {
        "status": "ok", "mode": "static (GitHub Pages)", "built": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "data_checks": {"ok": True, "grids": checks["grids"], "osm": checks["osm"]},
        "weather": "fetched by the browser from api.open-meteo.com; no server-side cache",
    })
    n = sum(1 for _ in out.rglob("*") if _.is_file())
    print(f"built {out} ({n} files)")


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else ROOT / "site")
