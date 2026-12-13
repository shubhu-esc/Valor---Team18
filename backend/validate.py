"""python -m backend.validate  -> checks every published dataset; exit code 1 on any issue."""
import sys
from .data import validate_all

r = validate_all()
for i in r["issues"]:
    print("ISSUE:", i)
print("grids:", r["grids"]); print("osm:", r["osm"]); print("OK" if r["ok"] else "FAILED")
sys.exit(0 if r["ok"] else 1)
