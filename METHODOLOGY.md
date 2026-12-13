# Watchout — methodology

Watchout is a **relative planning screen**. It ranks 300 m cells *within one city* to suggest where shade and greening might help most. It does not measure heat exposure, has not been validated against field data, and its weights are prototype choices, not calibrated ones.

## Grid
Each city has a grid area of about 7 × 7 km (24 × 24 cells of 300 m) centred on its OSM `place=city` node. Kathmandu and Lalitpur share a 30 × 26 grid ("kathmandu-core") covering central Kathmandu and northern Lalitpur. The grid covers the city centre, not the whole municipality. A 300 m cell holds about 9 native Landsat thermal pixels (100 m) and about 900 Sentinel-2 or WorldCover pixels (10 m). Smaller cells would not add real thermal detail, and the app does not imply 300 m precision for the temperature layer.

## Layers (kept separate)
| Layer | Source | Per-cell value |
|---|---|---|
| Land-surface temperature (LST) | Landsat 8/9 C2 L2 ST_B10, 2024-03-01 to 05-31 | median across clear scenes of the cell mean, °C |
| NDVI | Sentinel-2 L2A B04/B08, same season | median across clear scenes of the cell mean |
| Built-up, vegetation, tree and water fractions | ESA WorldCover 2021 v200 | share of valid 10 m pixels |
| Open space | OSM snapshot (parks, gardens, grass and similar) | 0, 0.5 or 1 (see below), or unknown |

**LST processing:**
- Pixels flagged in QA_PIXEL bits 0–4 are dropped (fill, dilated cloud, cirrus, cloud, cloud shadow).
- Conversion: °C = DN × 0.00341802 + 149.0 − 273.15.
- A scene contributes to a cell only if at least 50% of the cell's pixels are clear. The cell value is the median across contributing scenes, and the scene count is stored as `lst_n`.
- Acquisition is about 10:30 Nepal time, so the layer shows morning surface heat in the pre-monsoon season, not the afternoon peak and not air temperature.

**NDVI processing:**
- Only SCL classes 4, 5 and 6 are kept (vegetation, bare, water).
- The −1000 BOA offset is applied for processing baseline 04.00 and later.
- NDVI = (B08 − B04) / (B08 + B04).
- The same 50% rule and median as for LST are used.

**WorldCover classes:**
- built-up = class 50;
- vegetation = classes 10, 20, 30, 40, 90, 95 and 100 (this includes cropland and grass);
- trees = class 10;
- water = class 80.

## Scores
| Score | Formula | When |
|---|---|---|
| Heat-risk index | `0.5·LST_norm + 0.3·built + 0.2·(1 − veg)` | the city has an LST layer |
| Heat-risk **proxy** | `0.6·built + 0.4·(1 − veg)` | **only** when there is no LST layer; labelled PROXY and "not a temperature" everywhere |
| Opportunity | `0.5·risk + 0.3·(1 − veg) + 0.2·open_space` | terms missing for the whole city are dropped and the weights re-normalised ("partial *") |
| Institution priority | `0.6·risk + 0.4·(1 − veg)` | with LST only |

- `LST_norm` is a min–max over the 2nd–98th percentiles of the city's own valid cells.
- `open_space`:
  - 0: no mapped green space in the cell (OSM loaded);
  - 0.5: mapped green under 0.5 ha;
  - 1: 0.5 ha or more;
  - unknown (not 0) when OSM is unavailable.
- A cell missing any required value gets no score. It is hatched and never ranked; a gap is never filled with 0.
- Map classes are **quintiles within the city**, labelled "bottom 20%" to "top 20%". They do not say how hot a place is in absolute terms, and they cannot be compared between cities.

## Cross-city comparison
The *Cities* tab shows city-level forecast values (one model point per city, all at the same valid time). It also shows grid-area means of land cover, NDVI and LST. The satellite layers use the same sensors, season and processing in every city, so they are comparable as context. However:
- LST depends strongly on elevation (Kathmandu valley about 1,300 m; Terai cities about 70–150 m) and on surface type: dry cropland can be hotter than a dense city at 10:30;
- the grid covers a different share of each municipality.

So the table is context, **not a ranking of city heat risk**. Within-city indices are never compared across cities.

## Weather
Weather is the Open-Meteo forecast (best-match models) for one point per city, proxied and cached by the backend. Every value is modelled, not observed. The app shows the valid time, the fetch time and the cache age, and labels a stale copy as stale.

The thunderstorm signal is weather code 95–99 or CAPE above 1000 J/kg in the next 48 hours. CAPE describes atmospheric instability: it is a forecast signal, not lightning detection. DHM remains the official source for alerts.

## Site Planner
The planner gives rule-based general guidance from the user's entries (plot, orientation, neighbours, priorities) and the cell context. It covers sun geometry by city latitude, shade, ventilation and planting. It is not an architectural, structural, engineering, code-compliance or safety assessment. Plot data stay in the browser.

## Limitations
- Surface temperature is not air temperature or human heat exposure. It is one season (2024) at a morning overpass.
- Land cover is the 2021 product year; NDVI and LST are 2024. Newer change is missing.
- OSM completeness varies a lot: unmapped does not mean absent.
- There are no station observations (DHM data are available only by formal request).
- Weights are not calibrated. Next steps:
  - field air- and globe-temperature transects;
  - DHM station validation;
  - review with municipal ward engineers, school administrators and foresters.
