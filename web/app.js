/* Watchout — Nepal urban heat & cooling-planning prototype.
   Rules: every value carries its data type, source and date; missing data stays null (never 0);
   incomplete cells are never ranked; partial scores are marked; sample data is labelled everywhere it is used;
   no city ever inherits another city's values. */
'use strict';

// ---------- Constants ----------
const SAMPLE_DATE = '2026-12-13';
const W_RISK = { lst: 0.5, built: 0.3, veg: 0.2 };
const W_OPP = { risk: 0.5, veg: 0.3, open: 0.2 };
const W_INST = { risk: 0.6, veg: 0.4 };
const W_PROXY = { built: 0.6, veg: 0.4 };
const params = new URLSearchParams(location.search);
const LS = { city: 'watchout.city', panel: 'watchout.panelWidth' };
// Two deployments, same data: the FastAPI backend (default), or a static site (GitHub Pages) built by
// scripts/build_static.py, which marks <html data-mode="static"> and pre-renders every API response as JSON.
const STATIC = document.documentElement.dataset.mode === 'static';
const API = STATIC ? 'api/v1' : '/api/v1';
const TYPE_TAG = {
  sample: '<span class="tag sample">SAMPLE</span>',
  satellite: '<span class="tag sat">SATELLITE</span>',
  model: '<span class="tag mod">FORECAST MODEL</span>',
  osm: '<span class="tag osm">OSM</span>',
  observed: '<span class="tag obs">OBSERVED</span>',
  proxy: '<span class="tag proxy">PROXY</span>',
  na: '<span class="tag na">UNAVAILABLE</span>',
};
const LST_SAMPLE_META = { label: 'Land-surface temperature', units: '°C', type: 'sample', source: 'Synthetic SAMPLE (demo mode ?demo=sample) — replaces the real Landsat layer', date: `generated ${SAMPLE_DATE}`, resolution: 'none — synthetic', license: 'n/a' };
const DEMO_SAMPLE = params.get('demo') === 'sample';

let GRID = null, COS = Math.cos(27.7 * Math.PI / 180);
const S = { cfg: null, city: null, manifest: { files: {} }, cells: [], meta: {}, lstMode: 'none', osm: { status: 'loading' }, wx: { status: 'loading' },
  spaces: [], insts: [], places: [], wards: [], munis: [], placeAreas: [], layer: 'heat', audience: 'municipality', selected: null, selPoint: null };

// ---------- Small helpers ----------
const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
const fin = Number.isFinite;
const distM = (la1, lo1, la2, lo2) => Math.hypot((la2 - la1) * 111320, (lo2 - lo1) * 111320 * COS);
const esc = s => String(s ?? '').replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
const pctTxt = v => fin(v) ? `${Math.round(v * 100)}%` : 'n/a';
const compass = d => ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(d / 45) % 8];
async function getJSON(url, { timeout = 15000, retries = 0, ...opt } = {}) {
  for (let i = 0; ; i++) {
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), timeout);
    try {
      const res = await fetch(url, { ...opt, signal: ctl.signal });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return await res.json();
    } catch (e) {
      if (i >= retries) throw e.name === 'AbortError' ? new Error('timed out') : e;
      await new Promise(r => setTimeout(r, 1200 * (i + 1)));
    } finally { clearTimeout(t); }
  }
}
const lsGet = k => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* quota/private mode: skip cache */ } };

// ---------- Data access (backend API, or static files + browser weather on GitHub Pages) ----------
const OM = 'https://api.open-meteo.com/v1/forecast'; // fixed host; same request as backend/weather.py
const WX_VARS = 'temperature_2m,relative_humidity_2m,apparent_temperature,wind_speed_10m,wind_direction_10m,cloud_cover,precipitation,rain,weather_code';
async function cachedWeather(key, params, ttl, check, opt) {
  const ck = `watchout.wxcache.${key}`, c = lsGet(ck), age = c ? Math.round((Date.now() - c.t) / 1000) : null;
  const src = { source: 'Open-Meteo forecast API (best-match model), fetched by your browser', license: 'CC BY 4.0', type: 'forecast model' };
  const wrap = (status, reason) => ({ status, fetched_at: new Date(c.t).toISOString(), age_s: Math.round((Date.now() - c.t) / 1000), data: c.data, ...src, ...(reason ? { reason } : {}) });
  if (c && age < ttl) return wrap('fresh');
  try {
    const j = await getJSON(`${OM}?${new URLSearchParams(params)}`, opt);
    if (!check(j)) throw new Error('unexpected forecast shape');
    lsSet(ck, { t: Date.now(), data: j });
    return { status: 'fresh', fetched_at: new Date().toISOString(), age_s: 0, data: j, ...src };
  } catch (e) {
    return c ? wrap('stale', `provider unreachable (${e.message})`) : { status: 'unavailable', reason: `provider unreachable (${e.message})`, data: null, fetched_at: null, age_s: null, ...src };
  }
}
async function api(path, opt) {
  if (!STATIC) return getJSON(API + path, opt);
  const m = path.match(/^\/cities\/([a-z0-9-]+)\/weather$/);
  if (m) {
    const c = S.cfg.cities.find(x => x.id === m[1]);
    const r = await cachedWeather(`city.${c.id}`, { latitude: c.lat, longitude: c.lon, current: WX_VARS, hourly: WX_VARS + ',precipitation_probability,cape', timezone: 'Asia/Kathmandu', past_days: 7, forecast_days: 3 },
      900, j => j && j.current && j.hourly && Array.isArray(j.hourly.time), opt);
    return { city: c.id, lat: c.lat, lon: c.lon, ...r };
  }
  if (path === '/weather/compare') {
    const cs = S.cfg.cities;
    const r = await cachedWeather('compare', { latitude: cs.map(c => c.lat).join(','), longitude: cs.map(c => c.lon).join(','),
      current: 'temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,precipitation',
      daily: 'temperature_2m_max,temperature_2m_min,precipitation_probability_max', forecast_days: 1, timezone: 'Asia/Kathmandu' },
      1800, j => Array.isArray(j) && j.length === cs.length && j.every(x => x.current), opt);
    if (r.data) r.data = r.data.map((x, i) => ({ city: cs[i].id, ...x }));
    return r;
  }
  return getJSON(`${API}${path}.json`, opt);
}

function geoBBox(g) {
  let s = 90, w = 180, n = -90, e = -180;
  const walk = a => { if (typeof a[0] === 'number') { w = Math.min(w, a[0]); e = Math.max(e, a[0]); s = Math.min(s, a[1]); n = Math.max(n, a[1]); } else a.forEach(walk); };
  walk(g.coordinates);
  return { s, w, n, e };
}
function inRing(x, y, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
function inPoly(lat, lon, g, bb) {
  if (bb && (lat < bb.s || lat > bb.n || lon < bb.w || lon > bb.e)) return false;
  const polys = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
  return polys.some(p => inRing(lon, lat, p[0]) && !p.slice(1).some(h => inRing(lon, lat, h)));
}
function ringArea(ring) { // m²; shortcut: equirectangular, fine for small polygons, use turf.area if precision matters
  const k = 111320; let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++)
    a += ring[j][0] * COS * k * ring[i][1] * k - ring[i][0] * COS * k * ring[j][1] * k;
  return Math.abs(a / 2);
}
const featArea = g => g.type === 'Polygon' ? ringArea(g.coordinates[0]) : g.type === 'MultiPolygon' ? g.coordinates.reduce((s, p) => s + ringArea(p[0]), 0) : 0;

// ---------- City config ----------
async function loadConfig() {
  S.cfg = await api('/cities', { timeout: 8000, retries: 1 });
  try { S.manifest = await api('/manifest', { timeout: 8000 }); } catch { S.manifest = { files: {}, datasets: {} }; }
  const want = params.get('city') || lsGet(LS.city) || 'kathmandu';
  S.city = S.cfg.cities.find(c => c.id === want) || S.cfg.cities[0];
  lsSet(LS.city, S.city.id);
  const g = S.cfg.grids[S.city.grid];
  if (g) { GRID = { ...g, id: S.city.grid }; GRID.n = GRID.s + GRID.rows * GRID.dlat; GRID.e = GRID.w + GRID.cols * GRID.dlon; }
  COS = Math.cos(S.city.lat * Math.PI / 180);
}
const fileInfo = path => S.manifest.files?.[path] || null;

// ---------- Grid ----------
function makeCells() {
  if (!GRID) return [];
  const cells = [];
  for (let r = 0; r < GRID.rows; r++) for (let c = 0; c < GRID.cols; c++) {
    const s = GRID.s + r * GRID.dlat, w = GRID.w + c * GRID.dlon;
    cells.push({ id: `${r}_${c}`, r, c, bounds: [[s, w], [s + GRID.dlat, w + GRID.dlon]], lat: s + GRID.dlat / 2, lon: w + GRID.dlon / 2,
      lst: null, lst_n: null, ndvi: null, ndvi_n: null, built_frac: null, veg_frac: null, tree_frac: null, water_frac: null, valid_frac: null, gap: false,
      loc: { name: `Area ${r}_${c}`, kind: 'fallback', note: 'OSM not loaded', ward: null, muni: null }, open: null, insts: [] });
  }
  return cells;
}
function mulberry32(a) { return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
function valueNoise(seed, scale) {
  const rnd = mulberry32(seed), N = 64, tbl = Array.from({ length: N * N }, rnd);
  const at = (i, j) => tbl[((i % N + N) % N) * N + ((j % N + N) % N)];
  const sm = t => t * t * (3 - 2 * t);
  return (x, y) => {
    x /= scale; y /= scale; const i = Math.floor(x), j = Math.floor(y), fx = sm(x - i), fy = sm(y - j);
    const a = at(i, j) + (at(i + 1, j) - at(i, j)) * fx, b = at(i, j + 1) + (at(i + 1, j + 1) - at(i, j + 1)) * fx;
    return a + (b - a) * fy;
  };
}
// Synthetic surface temperature for the method demo only. Deliberately NOT derived from the real land-cover layers,
// so it cannot pass as a plausible real temperature map.
function fillSampleLST(cells) {
  const n1 = valueNoise(7, 4), n2 = valueNoise(11, 1.6), rnd = mulberry32(42);
  const core = [(GRID.s + GRID.n) / 2, (GRID.w + GRID.e) / 2];
  for (const c of cells) {
    const urban = Math.exp(-distM(c.lat, c.lon, core[0], core[1]) / 3000);
    c.lst = +(27 + 8 * urban + 3 * (0.65 * n1(c.c, c.r) + 0.35 * n2(c.c, c.r) - 0.5) + (rnd() - 0.5) * 0.6).toFixed(1);
  }
  for (const c of cells) if (Math.hypot(c.r - 22, c.c - 4) < 1.8) { c.lst = null; c.gap = true; } // simulated cloud-masked gap
}
async function loadGrid(cells) {
  S.meta = {};
  if (!GRID) return;
  try {
    const g = await api(`/cities/${S.city.id}/grid`, { timeout: 10000, retries: 1 });
    const byId = new Map(g.cells.map(x => [x.id, x]));
    for (const c of cells) {
      const v = byId.get(c.id) || {};
      for (const k of ['lst', 'lst_n', 'ndvi', 'ndvi_n', 'built_frac', 'veg_frac', 'tree_frac', 'water_frac', 'valid_frac']) c[k] = fin(v[k]) ? v[k] : null;
    }
    for (const [k, m] of Object.entries(g.layers || {})) S.meta[k] = { ...m, processed: m.processed || g.processed };
  } catch (e) { console.warn('Grid data unavailable for', S.city.id, e.message); S.gridError = e.message; }
  if (DEMO_SAMPLE) { // explicit demo switch only: synthetic values replace the real layer and are labelled SAMPLE everywhere
    for (const c of cells) c.lst = null;
    fillSampleLST(cells); S.meta.lst = { ...LST_SAMPLE_META }; S.lstMode = 'sample';
  } else S.lstMode = S.meta.lst ? 'real' : 'none';
  for (const k of Object.keys(S.meta)) S.meta[k].coverageNow = `${Math.round(100 * cells.filter(c => fin(c[k])).length / cells.length)}% of cells have a value`;
}

// ---------- Scoring (null-safe, layer-aware) ----------
function pctNorm(cells, key) { // min–max over 2nd–98th percentile of valid cells, clamped
  const v = cells.map(c => c[key]).filter(fin).sort((a, b) => a - b);
  if (v.length < 2) return () => null;
  const lo = v[Math.floor(0.02 * (v.length - 1))], hi = v[Math.ceil(0.98 * (v.length - 1))];
  return x => (fin(x) && hi > lo) ? clamp((x - lo) / (hi - lo)) : null;
}
function openFactor(open) {
  if (open === null) return null; // OSM unavailable: unknown, NOT zero
  if (!open.length) return 0;     // OSM loaded, nothing mapped here (OSM may be incomplete)
  return open.reduce((a, s) => a + s.area, 0) >= 5000 ? 1 : 0.5; // ≥0.5 ha mapped green area touching the cell
}
const layersAvail = () => ({ lst: !!S.meta.lst, built: !!S.meta.built_frac, veg: !!S.meta.veg_frac, osm: S.osm.status === 'snapshot' });
const missingTerms = A => [!A.lst && 'surface temperature', !A.osm && 'mapped open space'].filter(Boolean);
// A layer missing for the whole city → score is partial (re-weighted, consistently for every cell).
// A value missing in one cell of an available layer → that cell has no score and is never ranked.
function scoreCell(c, nL, A) {
  const lstN = A.lst ? nL(c.lst) : null, veg = c.veg_frac, b = c.built_frac, of = A.osm ? openFactor(c.open) : null;
  const risk = A.lst && A.built && A.veg && [lstN, b, veg].every(fin) ? W_RISK.lst * lstN + W_RISK.built * b + W_RISK.veg * (1 - veg) : null;
  const terms = [];
  if (A.lst) terms.push([W_OPP.risk, risk]);
  if (A.veg) terms.push([W_OPP.veg, fin(veg) ? 1 - veg : null]);
  if (A.osm) terms.push([W_OPP.open, of]);
  const opp = A.veg && terms.every(([, v]) => fin(v)) ? terms.reduce((s, [w, v]) => s + w * v, 0) / terms.reduce((s, [w]) => s + w, 0) : null;
  const instP = fin(risk) ? W_INST.risk * risk + W_INST.veg * (1 - veg) : null;
  // Heat-risk PROXY: only when no surface-temperature layer exists. Real predictors only; not a temperature.
  const proxy = !A.lst && A.built && A.veg && fin(b) && fin(veg) ? W_PROXY.built * b + W_PROXY.veg * (1 - veg) : null;
  return { lstN, risk, proxy, opp, of, partial: !(A.lst && A.osm), instP };
}
function scoreAll() {
  const nL = pctNorm(S.cells, 'lst'), A = layersAvail();
  for (const c of S.cells) Object.assign(c, scoreCell(c, nL, A));
}
const complete = c => fin(c.opp);
function rankLocalities(n = 12) { // best scored cell per locality
  const seen = new Set(), out = [];
  for (const c of S.cells.filter(complete).sort((a, b) => b.opp - a.opp)) {
    if (seen.has(c.loc.name)) continue;
    seen.add(c.loc.name); out.push(c);
    if (out.length === n) break;
  }
  return out;
}

function selfcheck() {
  const ok = (cond, msg) => console.assert(cond, 'Watchout selfcheck: ' + msg);
  const sum = o => Object.values(o).reduce((a, b) => a + b, 0);
  ok(scoreCell({ lst: null, built_frac: 1, veg_frac: 0, open: [] }, v => v, { lst: false, built: true, veg: true, osm: true }).proxy === 1 && scoreCell({ lst: 30, built_frac: 1, veg_frac: 0, open: [] }, v => 1, { lst: true, built: true, veg: true, osm: true }).proxy === null, 'proxy only without LST');
  ok([W_RISK, W_OPP, W_INST, W_PROXY].every(w => Math.abs(sum(w) - 1) < 1e-9), 'weights sum to 1');
  ok(S.cells.every(c => (c.risk === null || (c.risk >= 0 && c.risk <= 1)) && (c.opp === null || (c.opp >= 0 && c.opp <= 1))), 'scores in [0,1]');
  const id = v => v, all = { lst: true, built: true, veg: true, osm: true };
  ok(scoreCell({ lst: null, built_frac: 0.5, veg_frac: 0.3, open: [] }, id, all).opp === null, 'missing cell value -> no score');
  ok(scoreCell({ lst: 0.5, built_frac: 0.5, veg_frac: null, open: [] }, id, all).risk === null, 'missing vegetation -> no risk');
  ok(openFactor(null) === null && openFactor([]) === 0, 'unknown open space is null, mapped-none is 0');
  const p = scoreCell({ lst: 1, built_frac: 1, veg_frac: 0, open: null }, id, { ...all, osm: false });
  ok(p.partial && Math.abs(p.opp - 1) < 1e-9, 'partial opportunity re-weights without open-space term');
  const q = scoreCell({ lst: null, built_frac: 1, veg_frac: 0.2, open: [] }, id, { ...all, lst: false });
  ok(q.risk === null && q.partial && Math.abs(q.opp - 0.3 * 0.8 / 0.5) < 1e-9, 'no LST layer -> no risk, partial opportunity');
  ok(S.lstMode !== 'sample' || DEMO_SAMPLE, 'sample LST only in explicit demo mode');
  const t = rankLocalities();
  ok(t.every((c, i) => complete(c) && (i === 0 || t[i - 1].opp >= c.opp)), 'ranking sorted, scored cells only');
  ok(!S.cells.some(c => c.gap && fin(c.risk)), 'gap cells have no heat score');
  ok(S.lstMode !== 'none' || S.cells.every(c => c.lst === null && c.risk === null), 'city without LST has no heat values');
  console.log(`Watchout selfcheck done for ${S.city.name} (assert failures, if any, are listed above)`);
}

// ---------- OSM: bundled snapshot → (optional) live → unavailable ----------
async function loadOsm() {
  if (params.get('osm') === 'off') return { status: 'unavailable', why: 'disabled for testing (?osm=off)' };
  try {
    const j = await api(`/cities/${S.city.id}/osm`, { timeout: 30000, retries: 1 });
    return { status: 'snapshot', date: j.fetched || 'date unknown', data: j };
  } catch (e) { return { status: 'unavailable', why: /404/.test(e.message) ? `no bundled OSM snapshot for ${S.city.name}` : `snapshot could not be loaded (${e.message})` }; }
}

const GREEN_KIND = { park: 'park', garden: 'garden', playground: 'playground', grass: 'grass area', forest: 'forest/trees', recreation_ground: 'recreation ground', village_green: 'green' };
const INST_KIND = { school: 'school', college: 'college', university: 'university', hospital: 'hospital', kindergarten: 'kindergarten' };
const nameOf = p => p['name:en'] || p.name || null;

function attachOsm(gj) {
  for (const f of gj.features) {
    const p = f.properties, g = f.geometry;
    if (!g) continue;
    const isArea = /Polygon/.test(g.type);
    if (p.boundary === 'administrative' && isArea) {
      const a = { lvl: p.admin_level, name: p.name, en: nameOf(p), g, bb: geoBBox(g) };
      if (a.lvl === '9') S.wards.push(a); else if (a.lvl === '7') S.munis.push(a);
      continue;
    }
    if (p.place) {
      const nm = nameOf(p); if (!nm) continue;
      if (isArea) S.placeAreas.push({ name: nm, place: p.place, g, bb: geoBBox(g) });
      else if (g.type === 'Point') S.places.push({ name: nm, place: p.place, lat: g.coordinates[1], lon: g.coordinates[0] });
      continue;
    }
    const bb = geoBBox(g), lat = (bb.s + bb.n) / 2, lon = (bb.w + bb.e) / 2;
    if (p.amenity && INST_KIND[p.amenity]) S.insts.push({ f, name: nameOf(p), kind: INST_KIND[p.amenity], bb, lat, lon });
    else if ((GREEN_KIND[p.leisure] || GREEN_KIND[p.landuse]) && p.access !== 'private')
      S.spaces.push({ f, name: nameOf(p), kind: GREEN_KIND[p.leisure] || GREEN_KIND[p.landuse], bb, lat, lon, area: featArea(g) });
  }
  const hits = (c, b) => !(b.n < c.bounds[0][0] || b.s > c.bounds[1][0] || b.e < c.bounds[0][1] || b.w > c.bounds[1][1]);
  for (const c of S.cells) {
    c.loc = localityAt(c.lat, c.lon, c.id);
    c.open = S.spaces.filter(s => hits(c, s.bb));
    c.insts = S.insts.filter(s => hits(c, s.bb));
  }
  for (const x of [...S.spaces, ...S.insts]) { x.cell = cellAt(x.lat, x.lon); x.loc = x.cell?.loc || localityAt(x.lat, x.lon); }
}

// Locality from OSM only: containing place polygon → clear nearest place node (≤400 m) → "Unnamed area near X" (≤1.2 km) → area id.
function localityAt(lat, lon, fallbackId) {
  const ward = S.wards.find(a => inPoly(lat, lon, a.g, a.bb)), muni = S.munis.find(a => inPoly(lat, lon, a.g, a.bb));
  const m = ward?.name?.match(/^(.*)-0*(\d+)$/);
  const base = { ward: m ? `Ward ${m[2]}` : (ward?.en || null), wardRaw: ward?.name || null, muni: muni?.en || null };
  const id = fallbackId || cellAt(lat, lon)?.id;
  const area = S.placeAreas.find(a => inPoly(lat, lon, a.g, a.bb));
  if (area) return { ...base, name: area.name, kind: 'boundary', note: `inside mapped ${area.place} boundary (OSM)` };
  const near = S.places.map(p => ({ p, d: distM(lat, lon, p.lat, p.lon) })).sort((a, b) => a.d - b.d);
  const [a, b] = near;
  if (a && a.d <= 400 && (!b || b.p.name === a.p.name || b.d > 1.3 * a.d)) return { ...base, name: a.p.name, kind: 'nearest', note: `nearest mapped ${a.p.place} point, ${Math.round(a.d)} m away (OSM)` };
  if (a && a.d <= 1200) return { ...base, name: `Unnamed area near ${a.p.name}`, kind: 'near', note: `no clear match; nearest mapped place ${Math.round(a.d)} m away` };
  return { ...base, name: id ? `Area ${id}` : 'Unnamed area', kind: 'fallback', note: 'no mapped place nearby' };
}
function cellAt(lat, lon) {
  if (!GRID) return null;
  const r = Math.floor((lat - GRID.s) / GRID.dlat), c = Math.floor((lon - GRID.w) / GRID.dlon);
  return (r >= 0 && r < GRID.rows && c >= 0 && c < GRID.cols) ? S.cells[r * GRID.cols + c] : null;
}
const locLine = c => [c.loc.ward, c.loc.muni].filter(Boolean).join(', ');

// ---------- Map ----------
const map = L.map('map', { zoomControl: true, minZoom: 7 });
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19, className: 'base-tiles', // desaturated via CSS so data colours stay readable over streets
  attribution: 'Basemap &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
}).addTo(map);
map.attributionControl.setPrefix('<a href="https://leafletjs.com">Leaflet</a>');
map.setView([27.7, 85.32], 12);

// Within-city quintile classes (relative; never compared across cities). Breaks are computed after scoring.
const Q_LABELS = ['Bottom 20% of cells', '20–40%', '40–60%', '60–80%', 'Top 20% of cells'];
const qbin = k => v => S.breaks[k] ? S.breaks[k].filter(b => v > b).length : 0;
const HEAT_RAMP = ['#fff3d6', '#fdd49e', '#f9a061', '#e0603d', '#a8291f']; // used only by heat/temperature layers
const PAL = {
  heat: { short: 'Heat index', colors: HEAT_RAMP, labels: Q_LABELS, val: c => S.lstMode === 'none' ? c.proxy : c.risk, bin: qbin('heat') },
  lst: { short: 'Surface temp.', colors: HEAT_RAMP, labels: null, val: c => c.lst, bin: qbin('lst') },
  veg: { short: 'Green cover', title: 'Vegetation cover (WorldCover 2021)', colors: ['#f4f8f1', '#cfe5c4', '#8cc47e', '#3f9a52', '#145f32'], labels: ['< 10%', '10–25%', '25–40%', '40–60%', '≥ 60%'], val: c => c.veg_frac, bin: v => v < 0.1 ? 0 : v < 0.25 ? 1 : v < 0.4 ? 2 : v < 0.6 ? 3 : 4 },
  ndvi: { short: 'NDVI', title: 'NDVI (Sentinel-2, pre-monsoon 2024)', colors: ['#f2efe6', '#d8e3b8', '#9fc77c', '#56a05a', '#1f6b3a'], labels: ['< 0.10', '0.10–0.20', '0.20–0.30', '0.30–0.50', '≥ 0.50'], val: c => c.ndvi, bin: v => v < 0.1 ? 0 : v < 0.2 ? 1 : v < 0.3 ? 2 : v < 0.5 ? 3 : 4 },
  opp: { short: 'Opportunity', title: 'Greening/shade opportunity', colors: ['#f1f0f6', '#cfcde3', '#a19dc9', '#7469ac', '#4a2f83'], labels: Q_LABELS, val: c => c.opp, bin: qbin('opp') },
};
const heatTitle = () => S.lstMode === 'none' ? 'Heat-risk PROXY (no temperature data)' : `Relative heat-risk index${S.lstMode === 'sample' ? ' (SAMPLE)' : ''}`;
const layerTitle = k => k === 'heat' ? heatTitle() : k === 'lst' ? `Land-surface temperature${S.lstMode === 'sample' ? ' (SAMPLE)' : ''}` : PAL[k].title;
function computeBreaks() {
  S.breaks = {};
  const q = (vals, ps) => { const v = vals.filter(fin).sort((a, b) => a - b); return v.length >= 5 ? ps.map(p => v[Math.floor(p * (v.length - 1))]) : null; };
  for (const k of ['heat', 'lst', 'opp']) S.breaks[k] = q(S.cells.map(PAL[k].val), [0.2, 0.4, 0.6, 0.8]);
  const b = S.breaks.lst;
  PAL.lst.labels = b ? [`< ${b[0].toFixed(1)} °C`, `${b[0].toFixed(1)}–${b[1].toFixed(1)}`, `${b[1].toFixed(1)}–${b[2].toFixed(1)}`, `${b[2].toFixed(1)}–${b[3].toFixed(1)}`, `≥ ${b[3].toFixed(1)} °C`] : Q_LABELS;
}
const layerAvailable = k => k === 'veg' ? !!S.meta.veg_frac : k === 'ndvi' ? !!S.meta.ndvi : k === 'lst' ? S.lstMode !== 'none' && S.cells.some(c => fin(c.lst)) : S.cells.some(c => fin(PAL[k].val(c)));

let gridLayer, selLayer, overlays = {}, legendCtl;
const cellRects = new Map();
function drawGrid() {
  if (gridLayer) gridLayer.remove();
  gridLayer = L.layerGroup().addTo(map);
  cellRects.clear();
  for (const c of S.cells) {
    const rect = L.rectangle(c.bounds, { weight: 0.3, color: '#ffffff', opacity: 0.7, fillOpacity: 0.55 });
    rect.on('click', e => { if (!window.Planner?.picking) select(c, true, { lat: e.latlng.lat, lon: e.latlng.lng, label: c.loc.name }); }); // in pick mode the map click places the plot pin
    rect.bindTooltip(() => esc(c.loc.name), { sticky: true, direction: 'top', className: 'cell-tip' });
    rect.addTo(gridLayer);
    cellRects.set(c.id, rect);
  }
  restyle();
  if (GRID) L.rectangle([[GRID.s, GRID.w], [GRID.n, GRID.e]], { fill: false, color: '#334155', weight: 1.2, dashArray: '5 5', interactive: false }).addTo(gridLayer);
}
function restyle() {
  const P = PAL[S.layer], avail = layerAvailable(S.layer);
  for (const c of S.cells) {
    const v = P.val(c), rect = cellRects.get(c.id);
    rect.setStyle({ fillColor: fin(v) ? P.colors[P.bin(v)] : '#bbb', fillOpacity: avail ? 0.5 : 0, opacity: avail ? 0.6 : 0.15 });
    rect.getElement()?.classList.toggle('nodata', avail && !fin(v));
  }
  document.querySelectorAll('.layer-switch button').forEach(b => { const off = !layerAvailable(b.dataset.layer); b.classList.toggle('off', off); b.title = off ? 'Not available for this city' : ''; });
  renderLegend();
}

function layerSourceNote(k) {
  const m = S.meta, wc = `${TYPE_TAG.satellite} ESA WorldCover 2021`, osm = layersAvail().osm ? ` + ${TYPE_TAG.osm} open space` : '';
  const lst = S.lstMode === 'sample' ? `${TYPE_TAG.sample} synthetic surface temperature` : S.lstMode === 'real' ? `${TYPE_TAG.satellite} Landsat 8/9, ${esc(m.lst.date)}` : '';
  if (k === 'veg') return `${wc} · 10 m pixels → ${GRID.cell_m} m cell fraction`;
  if (k === 'ndvi') return `${TYPE_TAG.satellite} Sentinel-2 L2A, ${esc(m.ndvi.date)} · 10 m → ${GRID.cell_m} m mean`;
  if (k === 'lst') return `${lst} · ${esc(m.lst?.acquisition_time || '')} · 100 m thermal pixels`;
  if (k === 'heat' && S.lstMode === 'none') return `${TYPE_TAG.proxy} ${wc} built-up and vegetation only: proxy = ${W_PROXY.built}·built-up + ${W_PROXY.veg}·(1 − vegetation)`;
  return [lst, wc].filter(Boolean).join(' + ') + (k === 'opp' ? osm : '');
}
function renderLegend() {
  if (legendCtl) legendCtl.remove();
  const P = PAL[S.layer], title = layerTitle(S.layer);
  legendCtl = L.control({ position: 'bottomleft' });
  legendCtl.onAdd = () => {
    const d = L.DomUtil.create('div', 'legend');
    d.setAttribute('role', 'note'); d.setAttribute('aria-label', 'Map legend');
    L.DomEvent.disableClickPropagation(d);
    if (!GRID || !S.cells.length) { d.innerHTML = `<div class="lg-title">${esc(title)}</div><div class="lg-note warn">No grid data for ${esc(S.city.name)}.</div>`; return d; }
    if (!layerAvailable(S.layer)) {
      d.innerHTML = `<div class="lg-title">${esc(title)} ${TYPE_TAG.na}</div><div class="lg-note">Not available for ${esc(S.city.name)}. Nothing is copied from other cities.</div>`;
      return d;
    }
    const partial = S.layer === 'opp' && S.cells.find(complete)?.partial;
    const rel = ['heat', 'opp', 'lst'].includes(S.layer);
    d.innerHTML = `<div class="lg-title">${esc(title)}${partial ? ' <span class="tag warn-tag">PARTIAL</span>' : ''}</div>
      ${P.colors.map((c, i) => `<div class="lg-row"><i style="background:${c}"></i>${P.labels[i]}</div>`).join('')}
      <div class="lg-row"><i class="lg-hatch"></i>No valid data</div>
      <div class="lg-src">${layerSourceNote(S.layer)}</div>
      ${partial ? `<div class="lg-note warn">Partial: excludes ${missingTerms(layersAvail()).join(' and ')}.</div>` : ''}
      ${S.layer === 'heat' || S.layer === 'lst' ? `<div class="lg-note">${S.lstMode === 'none' ? 'Proxy from land cover — <b>not a temperature or heat measurement</b>.' : 'Surface temperature ≠ air temperature or human heat exposure.'}</div>` : ''}
      <div class="lg-note">${GRID.cell_m} m display cells${rel ? `; classes are quintiles within ${esc(S.city.name)}` : ''}.</div>`;
    return d;
  };
  legendCtl.addTo(map);
}

const LayerSwitch = L.Control.extend({
  options: { position: 'topright' },
  onAdd() {
    const d = L.DomUtil.create('div', 'layer-switch');
    d.setAttribute('role', 'radiogroup'); d.setAttribute('aria-label', 'Map layer');
    d.innerHTML = Object.entries(PAL)
      .map(([k, P]) => `<button type="button" role="radio" data-layer="${k}" aria-checked="${k === S.layer}">${P.short}</button>`).join('');
    L.DomEvent.disableClickPropagation(d);
    d.querySelectorAll('button').forEach(btn => L.DomEvent.on(btn, 'click', () => {
      S.layer = btn.dataset.layer;
      d.querySelectorAll('button').forEach(b => b.setAttribute('aria-checked', b === btn));
      restyle();
    }));
    return d;
  },
});
new LayerSwitch().addTo(map);

function drawOsmOverlays() {
  overlays['Green spaces (OSM)'] = L.geoJSON({ type: 'FeatureCollection', features: S.spaces.map(s => s.f) }, {
    style: { color: '#0f766e', weight: 1.2, fillColor: '#14b8a6', fillOpacity: 0.12 },
    pointToLayer: (f, ll) => L.circleMarker(ll, { radius: 3, color: '#0f766e', weight: 1, fillOpacity: 0.8 }),
    onEachFeature: (f, l) => l.bindTooltip(`${esc(nameOf(f.properties) || 'Unnamed')} — ${GREEN_KIND[f.properties.leisure] || GREEN_KIND[f.properties.landuse]} (OSM)`),
  });
  overlays['Schools & institutions (OSM)'] = L.layerGroup(S.insts.map(s => L.circleMarker([s.lat, s.lon], { radius: 3.5, color: '#1e3a8a', weight: 1, fillColor: '#3b82f6', fillOpacity: 0.9 })
    .bindTooltip(`${esc(s.name || 'Unnamed')} — ${s.kind} (OSM)`)));
  overlays['Ward boundaries (OSM)'] = L.geoJSON({ type: 'FeatureCollection', features: S.wards.map(w => ({ type: 'Feature', properties: {}, geometry: w.g })) },
    { style: { color: '#475569', weight: 0.8, dashArray: '3 3', fill: false }, interactive: false });
  overlays['Green spaces (OSM)'].addTo(map);
  overlays['Ward boundaries (OSM)'].addTo(map);
  L.control.layers(null, overlays, { collapsed: true, position: 'topright' }).addTo(map);
  map.attributionControl.addAttribution(`Map data &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors, <a href="https://opendatacommons.org/licenses/odbl/">ODbL</a> (${S.osm.status} ${esc(S.osm.date)})`);
}

// ---------- Selection, popups and recommendations ----------
function select(c, fromMap, pt) {
  S.selected = c;
  S.selPoint = pt || { lat: c.lat, lon: c.lon, label: c.loc.name }; // used by "Plan a site here"
  if (selLayer) selLayer.remove();
  selLayer = L.rectangle(c.bounds, { fill: false, color: '#0f172a', weight: 2.5, interactive: false }).addTo(map);
  if (!fromMap) map.flyToBounds(L.latLngBounds(c.bounds).pad(4), { maxZoom: 16, duration: 0.6 });
  L.popup({ maxWidth: 320, autoPanPadding: [20, 20] }).setLatLng([c.lat, c.lon]).setContent(popupHtml(c)).openOn(map);
  showTab('list');
  renderSelected();
}

const pct = v => fin(v) ? Math.round(v * 100) : '–';
const f2 = (v, d = 2) => fin(v) ? v.toFixed(d) : '<i>unavailable</i>';
const HEAT_CLASS = ['bottom 20%', '20–40th percentile', '40–60th percentile', '60–80th percentile', 'top 20%'];
const classOf = v => fin(v) ? `${HEAT_CLASS[PAL.heat.bin(v)]} in ${esc(S.city.name)}` : 'unavailable';
const lstTag = () => S.lstMode === 'sample' ? TYPE_TAG.sample : S.lstMode === 'real' ? TYPE_TAG.satellite : TYPE_TAG.na;
const heatTag = () => S.lstMode === 'none' ? TYPE_TAG.proxy : lstTag();
const heatVal = c => S.lstMode === 'none' ? c.proxy : c.risk;

function openStatus(c) {
  if (c.open === null) return { txt: 'Open-space data unavailable', cls: 'warn' };
  if (!c.open.length) return { txt: 'No mapped open space found (OSM may be incomplete)', cls: '' };
  const named = c.open.find(s => s.name);
  return { txt: `${c.open.length} mapped green/open space${c.open.length > 1 ? 's' : ''}${named ? ` incl. ${esc(named.name)}` : ''}`, cls: 'ok' };
}
function quality(c) {
  const q = [], m = S.meta;
  if (S.lstMode === 'sample') q.push('<b>DEMO MODE: surface temperature is SAMPLE (synthetic)</b>; heat values and rankings show the method only. Remove ?demo=sample for real data.');
  if (S.lstMode === 'none') q.push(`No surface-temperature data for ${esc(S.city.name)}: the heat layer is a land-cover PROXY, not a temperature; opportunity is partial.`);
  if (S.lstMode === 'real') q.push(`Surface temperature is a Landsat ${esc(m.lst.date)} composite at ${esc(m.lst.acquisition_time || 'morning overpass')}${fin(c.lst_n) ? ` (${c.lst_n} clear scenes for this cell)` : ''}. It is land-surface, not air, temperature, and not afternoon peak heat.`);
  if (c.gap) q.push('Surface temperature missing here (simulated cloud-masked pixels): no score.');
  if (m.veg_frac) q.push(`Vegetation and built-up cover are from the ESA WorldCover 2021 product; changes since 2021 are not shown.${fin(c.valid_frac) ? ` Valid pixels in this cell: ${pctTxt(c.valid_frac)}.` : ''}`);
  q.push('Inputs differ in resolution and date; the combined index is an approximate, relative planning screen — not a validated heat map.');
  if (c.loc.kind !== 'boundary' && c.loc.kind !== 'nearest') q.push(`Locality name: ${esc(c.loc.note || 'OSM unavailable')}.`);
  return q;
}
function sourcesLine() {
  const m = S.meta, osm = layersAvail().osm ? `OSM snapshot ${esc(S.osm.date)}` : 'OSM unavailable';
  return [m.lst && `Surface temp.: ${esc(m.lst.source)}, ${esc(m.lst.date)}`, m.ndvi && `NDVI: Sentinel-2 L2A, ${esc(m.ndvi.date)}`, m.veg_frac && `Land cover: ${esc(m.veg_frac.source)}`, osm].filter(Boolean).join(' · ');
}

function popupHtml(c) {
  const os = openStatus(c);
  return `<div class="pp">
    <div class="pp-title">${esc(c.loc.name)}</div>
    <div class="pp-sub">${esc(locLine(c)) || 'Ward/municipality unavailable'} · ${esc(S.city.name)}</div>
    ${fin(heatVal(c)) ? `<div class="pp-est">${S.lstMode === 'none' ? 'Heat-risk proxy' : 'Heat-risk index'}: <b>${classOf(heatVal(c))}</b> ${heatTag()}</div>`
      : `<div class="pp-est warn">Heat index unavailable — missing input in this cell.</div>`}
    <table>
      <tr><td>Surface temp. ${lstTag()}</td><td>${S.lstMode === 'none' ? '<i>no data</i>' : f2(c.lst, 1) + (fin(c.lst) ? ' °C' : '')}</td></tr>
      <tr><td>NDVI ${S.meta.ndvi ? TYPE_TAG.satellite : TYPE_TAG.na}</td><td>${f2(c.ndvi)}</td></tr>
      <tr><td>Vegetation cover ${TYPE_TAG.satellite}</td><td>${pctTxt(c.veg_frac)} <span class="muted">(trees ${pctTxt(c.tree_frac)})</span></td></tr>
      <tr><td>Built-up ${TYPE_TAG.satellite}</td><td>${pctTxt(c.built_frac)}</td></tr>
      <tr><td>Open space ${TYPE_TAG.osm}</td><td class="${os.cls}">${os.txt}</td></tr>
    </table>
    <details><summary>Score breakdown</summary>${breakdownHtml(c)}</details>
    <div class="pp-src">${sourcesLine()}</div>
    <div class="pp-more">Recommendation for <b>${AUD[S.audience].label}</b> in the side panel.</div>
  </div>`;
}
function breakdownHtml(c) {
  const A = layersAvail(), rows = [];
  if (fin(c.risk)) rows.push(`<tr><td>0.5 × surface temp. (normalised ${f2(c.lstN)})</td><td>${(W_RISK.lst * c.lstN).toFixed(2)}</td></tr>
    <tr><td>0.3 × built-up</td><td>${(W_RISK.built * c.built_frac).toFixed(2)}</td></tr>
    <tr><td>0.2 × (1 − vegetation cover)</td><td>${(W_RISK.veg * (1 - c.veg_frac)).toFixed(2)}</td></tr>
    <tr class="tot"><td>Heat-risk index</td><td>${c.risk.toFixed(2)}</td></tr>`);
  else if (fin(c.proxy)) rows.push(`<tr><td>${W_PROXY.built} × built-up</td><td>${(W_PROXY.built * c.built_frac).toFixed(2)}</td></tr>
    <tr><td>${W_PROXY.veg} × (1 − vegetation cover)</td><td>${(W_PROXY.veg * (1 - c.veg_frac)).toFixed(2)}</td></tr>
    <tr class="tot"><td>Heat-risk PROXY (no temperature)</td><td>${c.proxy.toFixed(2)}</td></tr>`);
  else rows.push(`<tr><td colspan="2">Heat-risk index: not available (missing input in this cell).</td></tr>`);
  if (fin(c.opp)) {
    const terms = [A.lst && ['0.5 × risk', 0.5 * c.risk], ['0.3 × (1 − vegetation cover)', 0.3 * (1 - c.veg_frac)], A.osm && [`0.2 × open-space factor (${c.of})`, 0.2 * c.of]].filter(Boolean);
    const wsum = (A.lst ? 0.5 : 0) + 0.3 + (A.osm ? 0.2 : 0);
    rows.push(terms.map(([l, v]) => `<tr><td>${l}</td><td>${v.toFixed(2)}</td></tr>`).join(''));
    if (wsum < 1) rows.push(`<tr><td>÷ ${wsum.toFixed(1)} (available weights only)</td><td></td></tr>`);
    rows.push(`<tr class="tot"><td>Opportunity${c.partial ? ' (partial)' : ''}</td><td>${c.opp.toFixed(2)}</td></tr>`);
  } else rows.push('<tr><td colspan="2">Opportunity: not available — a required value is missing in this cell.</td></tr>');
  return `<table class="bd">${rows.join('')}</table><p class="small">Surface temp. normalised over valid cells of this city only (2nd–98th percentile). Weights are prototype choices, not calibrated.</p>`;
}

const DISCLAIMER = 'Preliminary planning suggestion — not an engineering, architectural, or policy decision; requires site survey and local expertise.';
const windNow = () => S.wx.wind ? `modelled wind ${S.wx.status === 'cached' ? '(cached forecast) ' : ''}from ${S.wx.wind}` : 'wind forecast unavailable';
function nearestGreen(c, n = 3) {
  return S.spaces.filter(s => s.kind !== 'grass area' || s.area >= 2000)
    .map(s => ({ s, d: distM(c.lat, c.lon, s.lat, s.lon) })).sort((a, b) => a.d - b.d).slice(0, n);
}
const heatLine = c => fin(heatVal(c)) ? `${S.lstMode === 'none' ? 'Heat-risk PROXY (no temperature data)' : 'Heat-risk index'} in the ${classOf(heatVal(c))}${S.lstMode === 'sample' ? ' (SAMPLE temperature)' : ''}` : 'No heat index';

const AUD = {
  municipality: {
    label: 'Municipality & community',
    why: c => [`${heatLine(c)}; built-up ${pctTxt(c.built_frac)}, vegetation cover ${pctTxt(c.veg_frac)}.`,
      fin(c.opp) ? `Opportunity score ${c.opp.toFixed(2)}${c.partial ? ` (partial: excludes ${missingTerms(layersAvail()).join(' and ')})` : ''}.` : 'Not scored: a required value is missing.', openStatus(c).txt + '.'],
    ideas: c => ['Street trees or shade structures along open road edges, bus stops and chowks.',
      'Replace unused paved surfaces with planted or permeable ground where feasible.',
      c.open?.length ? `Add tree canopy and shaded seating in mapped open space (${esc(c.open.find(s => s.name)?.name || c.open[0].kind)}); protect existing trees.` : 'Look for unmapped public land (temple courtyards, school grounds, road verges) during a site walk.'],
    next: 'Ward office site walk to confirm public land, ownership, existing trees and utilities; check against real surface-temperature data before budgeting.',
    data: ['lst', 'veg_frac', 'built_frac', 'osm'],
  },
  residents: {
    label: 'Residents',
    why: c => {
      if (c.open === null) return ['Mapped green-space data unavailable, so nearby public spaces cannot be listed.'];
      const g = nearestGreen(c);
      return [g.length ? `Nearest mapped public green spaces: ${g.map(x => `${esc(x.s.name || 'unnamed ' + x.s.kind)} (${Math.round(x.d)} m)`).join('; ')}.` : 'No mapped public green space found nearby (OSM may be incomplete).',
        `Local context: ${heatLine(c).toLowerCase()}; vegetation cover ${pctTxt(c.veg_frac)}.`];
    },
    ideas: () => ['Mapped parks and gardens may offer shade; check actual tree cover in person.',
      'On hot afternoons, prefer routes along tree-lined streets or riverside green where you know they exist.',
      '<b>Cooler-route analysis is not implemented</b>: street-level shade and tree data are not available.'],
    next: 'Visit nearby spaces mid-afternoon to see real shade; add missing parks and trees to OpenStreetMap.',
    data: ['osm', 'veg_frac', 'ndvi'],
  },
  home: {
    label: 'Home planning',
    why: c => [`Area context: ${heatLine(c).toLowerCase()}, vegetation cover ${pctTxt(c.veg_frac)}, built-up ${pctTxt(c.built_frac)}.`, `Airflow context: ${windNow()} — one model point for the city, not your plot.`],
    ideas: () => ['Shade west- and south-west-facing walls and windows from afternoon sun (eaves, awnings, climbers or deciduous trees).',
      'Light-coloured or planted roof surfaces can reduce roof heat gain.',
      'Openings on opposite sides of a room can help cross-ventilation; local breezes depend on neighbouring buildings.',
      'Keep some ground unpaved and planted around the house.'],
    next: 'Use the Site Planner for plot-specific preliminary guidance; consult a local architect or engineer before building.',
    data: ['lst', 'veg_frac', 'wx'],
  },
  schools: {
    label: 'Schools, institutions & businesses',
    why: c => {
      const ins = c.insts?.length ? `Mapped here: ${c.insts.slice(0, 3).map(i => `${esc(i.name || 'unnamed')} (${i.kind})`).join('; ')}${c.insts.length > 3 ? ` +${c.insts.length - 3} more` : ''}.` : (c.open === null ? 'Institution data unavailable.' : 'No mapped school/institution in this cell.');
      return [ins, fin(c.instP) ? `Institution priority ${c.instP.toFixed(2)} = 0.6 × heat-risk estimate + 0.4 × low vegetation${S.lstMode === 'sample' ? ' (uses SAMPLE temperature)' : ''}.` : `No heat-based priority (${S.lstMode === 'none' ? 'no temperature data' : 'missing input'}); vegetation cover ${pctTxt(c.veg_frac)}.`];
    },
    ideas: () => ['Shade over outdoor waiting, assembly, play and customer areas (trees, shade sails, pergolas).',
      'Prioritise exposed paved courtyards and forecourts; plant trees where roots and services allow.',
      'Keep courtyards open to breezes; avoid solid walls that trap heat.',
      'Drinking water near shaded spots.'],
    next: 'Map paved vs. shaded parts of the compound in the early afternoon of the hot season with staff and users.',
    data: ['lst', 'veg_frac', 'built_frac', 'osm'],
  },
};

function dataChips(keys) {
  const m = S.meta, chip = (cls, txt) => `<span class="chip ${cls}">${txt}</span>`;
  return keys.map(k => {
    if (k === 'osm') return layersAvail().osm ? chip('osm', `OSM snapshot · ${esc(S.osm.date)}`) : chip('na', 'OSM: unavailable');
    if (k === 'wx') return S.wx.data ? chip('mod', `Open-Meteo forecast · ${esc(S.wx.time)}${S.wx.status === 'stale' ? ' (stale)' : ''}`) : chip('na', 'Weather: unavailable');
    if (k === 'lst') return S.lstMode === 'none' ? chip('na', 'Surface temp.: none (proxy used)') : chip(S.lstMode === 'sample' ? 'sample' : 'sat', `Landsat surface temp. · ${esc(m.lst.date)}`);
    if (k === 'ndvi') return m.ndvi ? chip('sat', `Sentinel-2 NDVI · ${esc(m.ndvi.date.slice(0, 24))}`) : chip('na', 'NDVI: unavailable');
    return m[k] ? chip('sat', `${esc(m[k].label)} · WorldCover 2021`) : chip('na', `${k}: unavailable`);
  }).join('');
}
function recHtml(c) {
  const A = AUD[S.audience];
  return `<div class="rec">
    <div class="rec-h">Why this area</div><ul>${A.why(c).map(x => `<li>${x}</li>`).join('')}</ul>
    <div class="rec-h">General ideas</div><ul>${A.ideas(c).map(x => `<li>${x}</li>`).join('')}</ul>
    <div class="rec-h">Practical next step</div><p>${A.next}</p>
    <div class="rec-h">Data used</div><div class="chips">${dataChips(A.data)}</div>
    <div class="rec-h">Caveats</div><ul class="caveats">${quality(c).map(x => `<li>${x}</li>`).join('')}</ul>
    <p class="disclaimer">${DISCLAIMER}</p></div>`;
}

function renderSelected() {
  const el = document.getElementById('selected'), c = S.selected;
  if (!c) { el.innerHTML = `<p class="muted empty">Select an area on the map or in the list to see its summary and recommendation.</p>`; return; }
  el.innerHTML = `<div class="sel-head"><div><h2>${esc(c.loc.name)}</h2><div class="muted">${esc(locLine(c)) || 'Ward/municipality unavailable'}</div></div>
      <button type="button" class="x" aria-label="Clear selection">×</button></div>
    <div class="stats">
      <div class="stat"><span>${S.lstMode === 'none' ? 'Heat proxy <i class="mini proxy">proxy</i>' : `Heat index ${S.lstMode === 'sample' ? '<i class="mini sample">sample</i>' : ''}`}</span><b class="h${fin(heatVal(c)) ? PAL.heat.bin(heatVal(c)) : 'na'}">${fin(heatVal(c)) ? HEAT_CLASS[PAL.heat.bin(heatVal(c))] : 'n/a'}</b><small>within city</small></div>
      <div class="stat"><span>Surface temp. ${S.lstMode === 'sample' ? '<i class="mini sample">sample</i>' : ''}</span><b>${fin(c.lst) ? c.lst.toFixed(1) + ' °C' : 'n/a'}</b><small>${S.lstMode === 'real' ? 'Landsat, morning' : S.lstMode === 'sample' ? 'synthetic' : 'no data'}</small></div>
      <div class="stat"><span>Vegetation</span><b>${pctTxt(c.veg_frac)}</b><small>WorldCover 2021</small></div>
      <div class="stat"><span>Opportunity</span><b>${fin(c.opp) ? c.opp.toFixed(2) + (c.partial ? '*' : '') : 'n/a'}</b><small>${fin(c.opp) ? HEAT_CLASS[PAL.opp.bin(c.opp)] : ''}</small></div>
    </div>
    <div class="muted small">${GRID.cell_m} m cell ${c.id} · ${esc(S.city.name)}${c.partial && fin(c.opp) ? ' · *partial score' : ''}</div>
    ${['home', 'schools'].includes(S.audience) ? `<button type="button" class="btn-primary plan-here">Plan a site at ${esc(S.selPoint?.label || c.loc.name)}</button>` : ''}
    ${recHtml(c)}`;
  el.querySelector('.plan-here')?.addEventListener('click', () => Planner.open({ ...S.selPoint, use: S.audience === 'schools' ? (S.selPoint.kind === 'school' || S.selPoint.kind === 'kindergarten' ? 'school' : S.selPoint.kind ? 'institution' : 'school') : 'home' }));
  el.querySelector('.x').onclick = () => { S.selected = null; selLayer?.remove(); map.closePopup(); renderSelected(); };
}

// ---------- Lists per audience ----------
function renderList() {
  const el = document.getElementById('list'), head = document.getElementById('list-head');
  const A = layersAvail(), osmNA = !A.osm;
  const item = (title, sub, reason, onGo) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'item';
    b.innerHTML = `<span class="it-title">${title}</span><span class="it-sub">${sub}</span>${reason ? `<span class="it-why">${reason}</span>` : ''}`;
    b.onclick = onGo; return b;
  };
  el.innerHTML = '';
  if (!S.cells.length) { head.innerHTML = `<span class="warn">No grid data for ${esc(S.city.name)}.</span>`; return; }
  if (S.audience === 'municipality') {
    const miss = missingTerms(A);
    head.innerHTML = `Top localities by opportunity score (relative within ${esc(S.city.name)})${miss.length ? ` <span class="warn">— partial: excludes ${miss.join(' and ')}</span>` : ''}${S.lstMode === 'sample' ? ' <span class="tag sample">USES SAMPLE TEMPERATURE</span>' : ''}. One best cell per locality; cells with missing values excluded.`;
    rankLocalities().forEach((c, i) => el.appendChild(item(`${i + 1}. ${esc(c.loc.name)} <span class="score">${c.opp.toFixed(2)}${c.partial ? '*' : ''}</span>`,
      esc(locLine(c)), `${fin(heatVal(c)) ? `heat ${S.lstMode === 'none' ? 'proxy' : 'index'} ${HEAT_CLASS[PAL.heat.bin(heatVal(c))]} · ` : ''}${fin(c.lst) ? `${c.lst.toFixed(1)} °C surface · ` : ''}vegetation ${pctTxt(c.veg_frac)} · built-up ${pctTxt(c.built_frac)} · ${openStatus(c).txt}`, () => select(c))));
  } else if (S.audience === 'residents') {
    if (osmNA) { head.innerHTML = '<span class="warn">Mapped green-space data unavailable</span> — cannot list nearby public spaces. Map layers still shown.'; return; }
    head.textContent = 'Largest named public green spaces mapped in OSM (unnamed ones are still on the map). Click any spot on the map to see the nearest ones. Cooler-route analysis is not implemented.';
    const named = S.spaces.filter(s => s.name && s.kind !== 'grass area' && s.cell).sort((a, b) => b.area - a.area).slice(0, 12);
    if (!named.length) head.textContent += ' No named green spaces are mapped inside this grid area.';
    named.forEach(s => el.appendChild(item(esc(s.name), `${s.kind} · ${esc(s.loc.name)}`, s.area ? `~${(s.area / 10000).toFixed(1)} ha mapped area` : '',
      () => select(s.cell, false, { lat: s.lat, lon: s.lon, label: s.name }))));
  } else if (S.audience === 'home') {
    head.innerHTML = 'General considerations — not site-specific advice. For guidance tailored to your plot size, road side and orientation, use the Site Planner.';
    const go = document.createElement('button');
    go.type = 'button'; go.className = 'btn-primary'; go.textContent = 'Open the Site Planner';
    go.onclick = () => Planner.open(S.selPoint ? { ...S.selPoint, use: 'home' } : { use: 'home' });
    el.appendChild(go);
    const d = document.createElement('div');
    d.className = 'rec'; d.innerHTML = `<ul>${AUD.home.ideas().map(x => `<li>${x}</li>`).join('')}</ul><p class="small">Airflow context: ${windNow()}.</p><p class="disclaimer">${DISCLAIMER}</p>`;
    el.appendChild(d);
  } else {
    if (osmNA) { head.innerHTML = '<span class="warn">Institution data unavailable</span> (OSM not loaded) — cannot list schools.'; return; }
    const ranked = A.lst;
    head.innerHTML = ranked
      ? `Mapped schools in cells with a high heat-risk index and low vegetation (priority = 0.6 × risk + 0.4 × low vegetation)${S.lstMode === 'sample' ? ' <span class="tag sample">USES SAMPLE TEMPERATURE</span>' : ''}. Select one, then “Plan a site”.`
      : `<span class="warn">No surface-temperature data for ${esc(S.city.name)} — not a heat ranking.</span> Mapped schools sorted by lowest surrounding vegetation cover (ESA WorldCover 2021). Select one, then “Plan a site”.`;
    const seen = new Set();
    S.insts.filter(i => i.cell && i.name && i.kind !== 'hospital' && (ranked ? fin(i.cell.instP) : fin(i.cell.veg_frac)))
      .sort((a, b) => ranked ? b.cell.instP - a.cell.instP : a.cell.veg_frac - b.cell.veg_frac)
      .filter(i => !seen.has(i.name) && seen.add(i.name)).slice(0, 12)
      .forEach(i => el.appendChild(item(`${esc(i.name)}${ranked ? ` <span class="score">${i.cell.instP.toFixed(2)}</span>` : ''}`, `${i.kind} · ${esc(i.cell.loc.name)}`,
        `${fin(i.cell.risk) ? `heat index ${HEAT_CLASS[PAL.heat.bin(i.cell.risk)]} · ` : ''}vegetation ${pctTxt(i.cell.veg_frac)}`, () => select(i.cell, false, { lat: i.lat, lon: i.lon, label: i.name, kind: i.kind }))));
  }
}

// ---------- Header: city picker, status chips, banner ----------
function renderCityPicker() {
  const sel = document.getElementById('city');
  sel.innerHTML = S.cfg.cities.map(c => `<option value="${c.id}"${c.id === S.city.id ? ' selected' : ''}>${esc(c.name)}</option>`).join('');
  sel.onchange = () => { lsSet(LS.city, sel.value); const p = new URLSearchParams(location.search); p.set('city', sel.value); location.search = p; };
  document.getElementById('city-sub').textContent = `${S.city.municipality} · ${S.city.province}`;
}
function renderStatus() {
  const chip = (cls, txt, title) => `<span class="st ${cls}" title="${esc(title || txt)}"><span class="st-k">${txt}</span></span>`;
  const lst = { sample: chip('sample', 'Surface temp.: SAMPLE', 'Demo mode: synthetic surface temperature'),
    real: chip('sat', `Surface temp.: Landsat ${esc(S.meta.lst?.date?.slice(0, 4))}`, `${S.meta.lst?.source}; ${S.meta.lst?.date}`),
    none: chip('na', 'Surface temp.: none · proxy', 'No surface-temperature layer; heat layer is a land-cover proxy') }[S.lstMode];
  const ndvi = S.meta.ndvi ? chip('sat', 'NDVI: Sentinel-2 2024', `${S.meta.ndvi.source}; ${S.meta.ndvi.date}`) : chip('na', 'NDVI: none');
  const lc = S.meta.veg_frac ? chip('sat', 'Land cover: 2021', `${S.meta.veg_frac.source}, ${S.meta.veg_frac.license}`) : chip('na', 'Land cover: none');
  const osm = { loading: chip('', 'OSM: loading…'), unavailable: chip('na', 'OSM: unavailable', S.osm.why) }[S.osm.status] || chip('osm', `OSM: ${esc(S.osm.date)}`, `OpenStreetMap snapshot retrieved ${S.osm.date}`);
  const wx = !S.wx.status || S.wx.status === 'loading' ? chip('', 'Forecast: loading…')
    : !S.wx.data ? chip('na', 'Forecast: unavailable', S.wx.reason)
    : chip(S.wx.status === 'stale' ? 'stale' : 'mod', `Forecast${S.wx.status === 'stale' ? ' (stale)' : ''}: ${esc(S.wx.time?.slice(11))} NPT`, `Open-Meteo forecast model, valid ${S.wx.time} NPT; fetched ${S.wx.fetchedTxt} (${S.wx.ageTxt} ago)`);
  document.getElementById('status').innerHTML = wx + lst + ndvi + lc + osm + chip('na', 'Stations: not connected', 'DHM / KMC station observations are not connected');
}
function renderBanner() {
  const b = document.getElementById('banner');
  b.hidden = S.lstMode === 'real' && !S.gridError;
  if (S.gridError) { b.className = 'banner sample'; b.innerHTML = `<b>Data unavailable</b><span>Grid data for ${esc(S.city.name)} could not be loaded from the backend (${esc(S.gridError)}). No values are shown.</span>`; }
  else if (S.lstMode === 'sample') { b.className = 'banner sample'; b.innerHTML = `<b>Demo · sample data</b><span>Surface temperature is <b>synthetic</b> (?demo=sample). Heat values and rankings are not real. <a href="?city=${S.city.id}">Show real data</a></span>`; }
  else if (S.lstMode === 'none') { b.className = 'banner info'; b.innerHTML = `<b>No temperature data</b><span>The heat layer for ${esc(S.city.name)} is a <b>land-cover proxy</b>, not a measurement.</span>`; }
}
const ago = s => !fin(s) ? '?' : s < 90 ? `${s} s` : s < 5400 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`;
const toNpt = iso => iso ? new Date(iso).toLocaleString('en-GB', { timeZone: 'Asia/Kathmandu', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) + ' NPT' : '?';

// ---------- Weather (via backend proxy of Open-Meteo; modelled) ----------
async function loadWeather() {
  const el = document.getElementById('weather');
  let r;
  try {
    if (params.get('wx') === 'off') throw new Error('disabled for testing (?wx=off)');
    r = await api(`/cities/${S.city.id}/weather`, { timeout: 25000 });
  } catch (e) { r = { status: 'unavailable', reason: e.message, data: null }; }
  if (!r.data) {
    S.wx = { status: 'unavailable', reason: r.reason }; renderStatus();
    el.innerHTML = `<div class="status err" role="status"><b>Weather forecast unavailable</b> for ${esc(S.city.name)} (${esc(r.reason || 'unknown')}). No cached forecast exists, so no values are shown.</div>${stationsHtml()}`;
    return;
  }
  const j = r.data, cur = j.current, u = j.current_units, h = j.hourly;
  const now = Math.max(0, h.time.findIndex(t => t >= cur.time.slice(0, 13) + ':00'));
  S.wx = { status: r.status, data: true, time: cur.time.replace('T', ' '), fetchedTxt: toNpt(r.fetched_at), ageTxt: ago(r.age_s), wind: `${compass(cur.wind_direction_10m)} (${cur.wind_direction_10m}°) at ${cur.wind_speed_10m} km/h` };
  renderStatus();
  const v = (x, unit) => (x === null || x === undefined) ? 'n/a' : `${x}${unit}`;
  const past = [...Array(now).keys()];
  const pastT = past.map(i => h.temperature_2m[i]).filter(fin), pastMax = pastT.length ? Math.max(...pastT) : null;
  const pastRain = past.reduce((s, i) => s + (h.precipitation[i] || 0), 0);
  const next = [...Array(48).keys()].map(i => now + i).filter(i => i < h.time.length);
  const capeAvail = next.some(i => fin(h.cape?.[i]));
  const storm = next.filter(i => (h.weather_code[i] >= 95 && h.weather_code[i] <= 99) || h.cape?.[i] > 1000);
  let stormHtml;
  if (storm.length) {
    const peak = storm.reduce((a, b) => ((h.cape?.[b] ?? -1) > (h.cape?.[a] ?? -1) ? b : a));
    stormHtml = `<div class="storm"><b>Thunderstorm-related forecast signal</b> in the next 48 h. Peak: ${h.time[peak].replace('T', ' ')} (code ${h.weather_code[peak]}, CAPE ${capeAvail ? v(h.cape[peak], ' J/kg') : 'unavailable'}).
      <div class="small">Forecast signal only — not lightning detection or a location-specific warning. Follow DHM for official alerts.</div></div>`;
  } else stormHtml = `<div class="storm none">No thunderstorm-related forecast signal (code 95–99 or CAPE &gt; 1000 J/kg) in the next 48 h.${capeAvail ? '' : ' CAPE unavailable — weather code only.'}</div>`;
  const rows = next.filter((_, k) => k % 3 === 0).map(i => `<tr><td>${h.time[i].slice(5, 16).replace('T', ' ')}</td><td>${h.temperature_2m[i]}</td><td>${h.relative_humidity_2m[i]}</td>
    <td>${h.wind_speed_10m[i]} ${compass(h.wind_direction_10m[i])}</td><td>${h.precipitation_probability?.[i] ?? 'n/a'}</td><td>${h.rain[i]}</td></tr>`).join('');
  el.innerHTML = `
    ${r.status === 'stale' ? `<div class="status warn-box" role="status"><b>Stale forecast.</b> ${esc(r.reason || 'Provider unreachable')} — showing the last cached response, fetched ${esc(toNpt(r.fetched_at))} (${ago(r.age_s)} ago).</div>` : ''}
    <p class="small">${TYPE_TAG.model} Open-Meteo model for one point in ${esc(S.city.name)} (${S.city.lat}, ${S.city.lon}; marked on the map). <b>Not a station reading and not neighbourhood-level heat.</b></p>
    <div class="wx-card">
      <div class="wx-top"><span class="wx-big">${v(cur.temperature_2m, u.temperature_2m)}</span><span class="muted">feels like ${v(cur.apparent_temperature, u.apparent_temperature)} (model)</span></div>
      <div class="wx-grid">
        <span>Humidity <b>${v(cur.relative_humidity_2m, u.relative_humidity_2m)}</b></span>
        <span>Wind <b>${v(cur.wind_speed_10m, ' ' + u.wind_speed_10m)} ${compass(cur.wind_direction_10m)}</b></span>
        <span>Cloud <b>${v(cur.cloud_cover, u.cloud_cover)}</b></span>
        <span>Rain <b>${v(cur.rain, ' ' + u.rain)}</b></span>
      </div>
      <div class="small muted">Valid ${cur.time.replace('T', ' ')} NPT · fetched ${esc(toNpt(r.fetched_at))} · cache age ${ago(r.age_s)}</div>
    </div>
    ${stormHtml}
    <p class="small"><b>Past 7 days</b> ${TYPE_TAG.model} (model, not station data): max ${fin(pastMax) ? pastMax.toFixed(1) : 'n/a'} °C, total precipitation ${pastRain.toFixed(1)} mm.</p>
    <div class="tbl-wrap"><table class="wx" aria-label="48 hour forecast, every 3 hours"><thead><tr><th>Time (NPT)</th><th>°C</th><th>RH %</th><th>Wind km/h</th><th>Rain %</th><th>Rain mm</th></tr></thead><tbody>${rows}</tbody></table></div>
    ${stationsHtml()}
    <p class="small">Source: <a href="https://open-meteo.com/" target="_blank" rel="noopener">Open-Meteo.com</a> (CC BY 4.0), ${STATIC ? 'fetched by your browser and cached locally' : 'fetched and cached by the Watchout backend'}.</p>`;
  if (S.audience === 'home') renderList();
  if (S.selected) renderSelected();
}
const stationsHtml = () => `<div class="status na"><b>Observed station data (DHM / KMC): not connected.</b> DHM releases observations through a formal data request (dhm.gov.np/request-data); no documented machine-readable KMC feed was found. No measured values are shown.</div>`;

// ---------- Cities: comparison + data coverage ----------
async function renderCities() {
  const el = document.getElementById('cities'), cities = S.cfg.cities, files = S.manifest.files || {};
  el.innerHTML = `<h3>Data coverage by city</h3><div id="coverage"></div>
    <h3>Weather now ${TYPE_TAG.model}</h3><p class="small">Same model and valid time for every city. One model point per city, not a measurement.</p><div id="cmp-wx" class="loading">Loading forecast comparison…</div>
    <h3>Satellite context ${TYPE_TAG.satellite}</h3><p class="small">Same sensors, season and processing for every grid area. Surface temperature also depends on elevation (Kathmandu valley ~1,300 m; Terai cities ~70–150 m) and surface type, so this is <b>context, not a ranking of city heat risk</b>.</p><div id="cmp-lc" class="loading">Loading…</div>`;
  const td = (cls, t, title) => `<td class="cv ${cls}" title="${esc(title || t)}">${t}</td>`;
  el.querySelector('#coverage').innerHTML = `<div class="tbl-wrap"><table class="coverage"><thead><tr><th>City</th><th>Forecast</th><th>OSM</th><th>Land cover</th><th>Surface temp.</th><th>NDVI</th><th>Stations</th></tr></thead><tbody>${
    cities.map(c => {
      const osm = files[`data/osm/${c.osm}.json`], g = files[`data/grid/${c.grid}.json`];
      return `<tr${c.id === S.city.id ? ' class="cur"' : ''}><th scope="row"><a href="?city=${c.id}">${esc(c.name)}</a></th>
        ${td('ok', 'live', 'Open-Meteo via backend, cached')}
        ${osm ? td('ok', esc(osm.retrieved), `${osm.elements} elements${c.osm !== c.id ? ` (shared ${c.osm} area)` : ''}`) : td('no', 'none')}
        ${g ? td('ok', '2021', `ESA WorldCover 2021, ${g.coverage}`) : td('no', 'none')}
        ${g?.lst_scenes ? td('ok', `2024 · ${g.lst_scenes} sc.`, `Landsat 8/9, ${g.lst_coverage}`) : td('no', 'none', 'No processed Landsat layer: heat shown as proxy')}
        ${g?.ndvi_scenes ? td('ok', `2024 · ${g.ndvi_scenes} sc.`, `Sentinel-2 L2A, ${g.ndvi_coverage}`) : td('no', 'none')}
        ${td('no', 'none', 'DHM / KMC observations not connected')}</tr>`;
    }).join('')}</tbody></table></div>
    <p class="small muted">Text, not colour, carries the status: a date or scene count (sc.) means available; “none” means not connected. Records: Data &amp; method tab, DATA.md.</p>`;
  const cmpEl = el.querySelector('#cmp-wx');
  try {
    const r = await api('/weather/compare', { timeout: 25000 });
    if (!r.data) throw new Error(r.reason || 'unavailable');
    const byId = Object.fromEntries(r.data.map(d => [d.city, d]));
    cmpEl.className = '';
    cmpEl.innerHTML = `${r.status === 'stale' ? `<div class="status warn-box">Stale comparison, fetched ${esc(toNpt(r.fetched_at))} (${ago(r.age_s)} ago).</div>` : ''}<div class="tbl-wrap"><table class="wx cmp"><thead><tr><th>City</th><th>Now °C</th><th>Feels</th><th>RH %</th><th>Today max / min</th><th>Rain chance</th></tr></thead><tbody>${
      cities.map(c => { const d = byId[c.id]; if (!d?.current) return `<tr><td>${esc(c.name)}</td><td colspan="5">unavailable</td></tr>`;
        return `<tr${c.id === S.city.id ? ' class="cur"' : ''}><td>${esc(c.name)}</td><td>${d.current.temperature_2m}</td><td>${d.current.apparent_temperature}</td><td>${d.current.relative_humidity_2m}</td><td>${d.daily.temperature_2m_max[0]} / ${d.daily.temperature_2m_min[0]}</td><td>${d.daily.precipitation_probability_max?.[0] ?? 'n/a'}%</td></tr>`; }).join('')
    }</tbody></table></div><p class="small muted">Open-Meteo (CC BY 4.0), valid ${esc(r.data[0]?.current?.time?.replace('T', ' ') || '?')} NPT, fetched ${esc(toNpt(r.fetched_at))}.</p>`;
  } catch (e) { cmpEl.className = 'status err'; cmpEl.textContent = `City forecast comparison unavailable (${e.message}). No values shown.`; }
  const lcEl = el.querySelector('#cmp-lc'), areas = [...new Set(cities.map(c => c.grid))];
  const med = v => { v = v.filter(fin); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; }; // mean over valid cells
  const st = Object.fromEntries(await Promise.all(areas.map(async a => {
    const cid = cities.find(c => c.grid === a).id;
    try {
      const g = await api(`/cities/${cid}/grid`, { timeout: 15000 });
      const col = k => g.cells.map(x => x[k]);
      return [a, { built: med(col('built_frac')), veg: med(col('veg_frac')), ndvi: med(col('ndvi')), lst: med(col('lst')), lstMeta: g.layers.lst, label: g.grid.label }];
    } catch { return [a, null]; }
  })));
  lcEl.className = '';
  lcEl.innerHTML = `<div class="tbl-wrap"><table class="wx cmp"><thead><tr><th>Grid area</th><th>Built-up</th><th>Vegetation</th><th>NDVI</th><th>Surface °C</th></tr></thead><tbody>${
    areas.map(a => { const s = st[a], names = cities.filter(c => c.grid === a).map(c => c.name).join(' / ');
      return s ? `<tr${S.city.grid === a ? ' class="cur"' : ''}><td>${esc(names)}<span class="small muted d-block">${esc(s.label)}</span></td><td>${pctTxt(s.built)}</td><td>${pctTxt(s.veg)}</td><td>${fin(s.ndvi) ? s.ndvi.toFixed(2) : 'n/a'}</td><td>${fin(s.lst) ? s.lst.toFixed(1) : 'n/a'}${s.lstMeta ? `<span class="small muted d-block">${s.lstMeta.scenes.length} scenes</span>` : ''}</td></tr>` : `<tr><td>${esc(names)}</td><td colspan="4">unavailable</td></tr>`; }).join('')
  }</tbody></table></div><p class="small muted">Means over valid cells of each central ~7 km grid area (not whole municipalities). Built-up/vegetation: ESA WorldCover 2021. NDVI: Sentinel-2 L2A, Mar–May 2024. Surface temperature: Landsat 8/9 C2 L2, per-cell Mar–May 2024 median, ~10:30 NPT overpass.${DEMO_SAMPLE ? ' (Demo mode does not change this table: it uses the real files.)' : ''}</p>`;
}

// ---------- About / data & method ----------
function renderAbout() {
  const m = S.meta;
  const row = (label, tag, src, date, res, cov) => `<tr><td>${label}</td><td>${tag}</td><td>${src}</td><td>${date}</td><td>${res}</td><td>${cov}</td></tr>`;
  const sat = k => m[k] ? row(esc(m[k].label), m[k].type === 'sample' ? TYPE_TAG.sample : TYPE_TAG.satellite, `${esc(m[k].source)}<br><span class="small muted">${esc(m[k].class ? 'class ' + m[k].class + '; ' : '')}${esc(m[k].quality ? m[k].quality + '; ' : '')}${esc(m[k].license)}</span>`, `${esc(m[k].date)}${m[k].acquisition_time ? '<br><span class="small muted">' + esc(m[k].acquisition_time) + '</span>' : ''}`, esc(m[k].resolution), esc(m[k].coverageNow)) : '';
  const scenes = m.lst?.scenes ? `<details class="small"><summary>Landsat scenes used (${m.lst.scenes.length})</summary><ul>${m.lst.scenes.map(x => `<li>${esc(x.id)} — ${esc(x.date)} ${esc(x.time_npt)} NPT, scene cloud ${x.scene_cloud_pct}%</li>`).join('')}</ul></details>` : '';
  const s2 = m.ndvi?.scenes ? `<details class="small"><summary>Sentinel-2 scenes used (${m.ndvi.scenes.length})</summary><ul>${m.ndvi.scenes.map(x => `<li>${esc(x.id)} — ${esc(x.date)}, scene cloud ${x.scene_cloud_pct}%</li>`).join('')}</ul></details>` : '';
  document.getElementById('about').innerHTML = `
    <p><b>Watchout</b> is a data-driven planning prototype to <b>prioritise where to look</b> for shade and greening in Nepalese cities, and to give preliminary site-planning guidance. It does not measure heat exposure and has not been validated against field measurements.</p>
    <h3>Layers for ${esc(S.city.name)}</h3><p class="small muted">${esc(GRID?.label || 'no grid')} · ${GRID ? `${GRID.rows} × ${GRID.cols} cells of ${GRID.cell_m} m` : ''}</p>
    <div class="tbl-wrap"><table class="meta"><thead><tr><th>Layer</th><th>Type</th><th>Source</th><th>Date</th><th>Resolution</th><th>Coverage</th></tr></thead><tbody>
      ${S.lstMode === 'none' ? row('Land-surface temperature', TYPE_TAG.na, 'No processed Landsat layer for this city — heat layer uses a land-cover PROXY', '', '', '') : sat('lst')}
      ${m.ndvi ? sat('ndvi') : row('NDVI', TYPE_TAG.na, 'No processed Sentinel-2 layer', '', '', '')}
      ${sat('veg_frac')}${sat('tree_frac')}${sat('built_frac')}${sat('water_frac')}
      ${layersAvail().osm ? row('Localities, wards, green spaces, institutions', TYPE_TAG.osm, 'OpenStreetMap via Overpass, dated snapshot (tags limited to names and feature types) — © OpenStreetMap contributors, ODbL 1.0', esc(S.osm.date), 'vector', `${S.places.length} places, ${S.spaces.length} green spaces, ${S.insts.length} institutions`)
        : row('Localities, wards, green spaces, institutions', TYPE_TAG.na, `Unavailable — ${esc(S.osm.why)}`, '', '', '')}
      ${row('Weather', TYPE_TAG.model, 'Open-Meteo forecast API (CC BY 4.0), via backend cache', 'live', 'one model point per city', 'city context only')}
      ${row('Station observations', TYPE_TAG.na, 'DHM / KMC not connected (formal request needed)', '', '', '')}
    </tbody></table></div>${scenes}${s2}
    <p class="small">Display cells are ${GRID?.cell_m || 300} m. Each holds ~9 native Landsat thermal (100 m) pixels, ~900 Sentinel-2/WorldCover 10 m pixels. Smaller cells would not add real thermal detail.</p>
    <h3>Method</h3>
    <p><code>heat-risk index = 0.5·surface_temp_norm + 0.3·built-up + 0.2·(1 − vegetation cover)</code><br>
    <code>heat-risk proxy = 0.6·built-up + 0.4·(1 − vegetation cover)</code> — used <b>only</b> where no surface-temperature layer exists; not a temperature.<br>
    <code>opportunity = 0.5·risk + 0.3·(1 − vegetation cover) + 0.2·open_space</code>; terms whose layer is missing for the whole city are dropped and the remaining weights re-normalised (marked <b>partial *</b>).<br>
    <code>institution priority = 0.6·risk + 0.4·(1 − vegetation cover)</code></p>
    <p class="small">Surface temperature is normalised over valid cells of the selected city only (2nd–98th percentile). Map classes are quintiles within the city. open_space: 0 = none mapped, 0.5 = &lt;0.5 ha mapped green, 1 = ≥0.5 ha; unknown (not 0) if OSM is unavailable. Cells missing a value are hatched and never ranked. Weights are prototype choices, not calibrated.</p>
    <p class="small">Locality names come only from OSM (containing place boundary, a clearly nearest place within 400 m, “Unnamed area near …” within 1.2 km, else an area id).</p>
    <h3>Limitations</h3>
    <ul>
      <li>Surface temperature is not air temperature or human heat exposure; Landsat passes at ~10:30 local time, before the afternoon peak.</li>
      <li>The surface temperature and NDVI are pre-monsoon 2024 composites; land cover is the 2021 product. Later change is missing.</li>
      <li>Weather is a model forecast for one point per city, not a measurement.</li>
      <li>OSM is incomplete; unmapped does not mean absent.</li>
      <li>The index is a planning screen, not a validated heat map.</li>
    </ul>
    <h3>Attribution</h3>
    <p class="small">Map data © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap contributors</a> (ODbL 1.0). Landsat-8/9 images courtesy of the U.S. Geological Survey. Contains modified Copernicus Sentinel data 2024. Land cover: © ESA WorldCover project 2021 / Contains modified Copernicus Sentinel data (2021) processed by ESA WorldCover consortium (<a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener">CC BY 4.0</a>). Satellite data accessed via Microsoft Planetary Computer. Weather: <a href="https://open-meteo.com/" target="_blank" rel="noopener">Open-Meteo.com</a> (CC BY 4.0). Map library: Leaflet; OSM conversion: osmtogeojson.</p>
    <p class="btn-row"><a class="btn" href="?city=${S.city.id}">Real data (default)</a> <a class="btn" href="?city=${S.city.id}&demo=sample">Demo: sample heat</a> <a class="btn" href="?city=${S.city.id}&osm=off">Test: OSM unavailable</a> <a class="btn" href="?city=${S.city.id}&wx=off">Test: weather unavailable</a></p>
    <p class="small muted">${STATIC ? `Static build (GitHub Pages) — data status: <a href="${API}/health.json" target="_blank" rel="noopener">health.json</a>` : `Backend status: <a href="${API}/health" target="_blank" rel="noopener">${API}/health</a>`} · Full notes: METHODOLOGY.md, DATA.md, SECURITY.md</p>`;
}

// ---------- Tabs, audience, side panel ----------
function showTab(name) {
  document.querySelectorAll('.tabs button').forEach(x => x.setAttribute('aria-selected', x.dataset.tab === name));
  document.querySelectorAll('.tab').forEach(x => x.hidden = x.id !== 'tab-' + name);
  const cities = document.getElementById('cities');
  if (name === 'cities' && S.cfg && !cities.dataset.done) { cities.dataset.done = 1; renderCities(); }
}
document.querySelectorAll('.tabs button').forEach(b => b.onclick = () => showTab(b.dataset.tab));
document.getElementById('audience').addEventListener('click', e => {
  const b = e.target.closest('button[data-aud]'); if (!b) return;
  S.audience = b.dataset.aud;
  document.querySelectorAll('#audience button').forEach(x => x.setAttribute('aria-checked', x === b));
  if (S.audience === 'schools') overlays['Schools & institutions (OSM)']?.addTo(map);
  showTab('list'); renderList(); renderSelected();
});

// Resizable side panel (desktop). Width persists in localStorage; keyboard: ←/→ (Shift = bigger steps), Home/End; double-click resets.
(function resizer() {
  const main = document.querySelector('main'), h = document.getElementById('resizer'), MIN = 320, DEF = 420;
  const max = () => Math.max(MIN, Math.min(760, main.clientWidth - 360));
  let w = lsGet(LS.panel) || DEF, raf = 0;
  const apply = (nw, save) => {
    w = Math.round(clamp(nw, MIN, max()));
    main.style.setProperty('--panel-w', w + 'px');
    h.setAttribute('aria-valuenow', w); h.setAttribute('aria-valuemax', max()); h.setAttribute('aria-valuetext', `Side panel ${w} pixels wide`);
    cancelAnimationFrame(raf); raf = requestAnimationFrame(() => map.invalidateSize({ pan: false }));
    if (save) lsSet(LS.panel, w);
  };
  h.setAttribute('aria-valuemin', MIN);
  apply(w);
  h.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    e.preventDefault(); h.focus(); // preventDefault stops text selection but also focus, so focus explicitly
    h.setPointerCapture(e.pointerId); document.body.classList.add('resizing');
    const move = ev => apply(main.getBoundingClientRect().right - ev.clientX);
    const up = () => { h.removeEventListener('pointermove', move); h.removeEventListener('pointerup', up); h.removeEventListener('pointercancel', up); document.body.classList.remove('resizing'); apply(w, true); };
    h.addEventListener('pointermove', move); h.addEventListener('pointerup', up); h.addEventListener('pointercancel', up);
  });
  h.addEventListener('keydown', e => {
    const step = e.shiftKey ? 64 : 16;
    const nw = { ArrowLeft: w + step, ArrowRight: w - step, Home: MIN, End: max() }[e.key];
    if (nw !== undefined) { e.preventDefault(); apply(nw, true); }
  });
  h.addEventListener('dblclick', () => apply(DEF, true));
  addEventListener('resize', () => apply(w));
})();

// Mobile bottom sheet: the panel slides over the map; a handle toggles it.
(function sheet() {
  const aside = document.querySelector('aside'), btn = document.getElementById('sheet-toggle');
  const set = open => {
    aside.classList.toggle('open', open); btn.setAttribute('aria-expanded', open);
    btn.querySelector('span').textContent = open ? 'Show map' : 'Show panel';
    setTimeout(() => map.invalidateSize(), 260);
  };
  btn.onclick = () => set(!aside.classList.contains('open'));
  window.openSheet = () => { if (matchMedia('(max-width: 900px)').matches) set(true); };
  window.closeSheet = () => { if (matchMedia('(max-width: 900px)').matches) set(false); };
})();

// ---------- Boot ----------
(async function main() {
  try { await loadConfig(); }
  catch (e) {
    const b = document.getElementById('banner');
    b.className = 'banner sample';
    b.innerHTML = STATIC ? `<b>Could not start</b><span>city data failed to load (${esc(e.message)}). Reload the page.</span>` : `<b>Could not start</b><span>the Watchout backend API did not respond (${esc(e.message)}). Start it with <code>python -m uvicorn backend.main:app --port 8000</code> — see README.md.</span>`;
    return;
  }
  document.title = `Watchout — ${S.city.name}`;
  renderCityPicker();
  // centre on the city's own point (Lalitpur shares the Kathmandu-core grid), zoomed to show the grid
  map.setView([S.city.lat, S.city.lon], GRID ? map.getBoundsZoom([[GRID.s, GRID.w], [GRID.n, GRID.e]]) : S.city.zoom);
  S.cells = makeCells();
  await loadGrid(S.cells);
  renderBanner(); renderStatus();
  map.attributionControl.addAttribution([S.meta.lst?.type === 'satellite' && 'Landsat: USGS', S.meta.ndvi && 'Contains modified Copernicus Sentinel data 2024', 'Land cover © ESA WorldCover 2021 (CC BY 4.0)', 'Weather: Open-Meteo (CC BY 4.0)'].filter(Boolean).join(' · '));
  L.circleMarker([S.city.lat, S.city.lon], { radius: 5, color: '#1d4ed8', weight: 2, fillColor: '#fff', fillOpacity: 1, interactive: true })
    .bindTooltip(`Open-Meteo forecast point for ${esc(S.city.name)} (modelled)`).addTo(map);
  loadWeather();
  document.getElementById('list-head').textContent = 'Loading OpenStreetMap snapshot…';

  S.osm = await loadOsm();
  if (S.osm.data) {
    attachOsm(osmtogeojson(S.osm.data));
    drawOsmOverlays();
  }
  scoreAll();
  computeBreaks();
  if (S.layer === 'heat' && !layerAvailable('heat') && layerAvailable('veg')) { // no heat data: open on a layer that has real values
    S.layer = 'veg';
    document.querySelectorAll('.layer-switch button').forEach(b => b.setAttribute('aria-checked', b.dataset.layer === 'veg'));
  }
  drawGrid();
  renderStatus(); renderAbout(); renderList(); renderSelected();
  document.getElementById('osm-note').innerHTML = layersAvail().osm
    ? `Locality names, wards, green spaces and institutions: © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap contributors</a>, ODbL (snapshot retrieved ${esc(S.osm.date)}). Unmapped ≠ absent.`
    : `<span class="warn">OpenStreetMap data unavailable (${esc(S.osm.why)}).</span> Locality names fall back to area ids; opportunity scores exclude open space.`;
  document.dispatchEvent(new CustomEvent('watchout:ready'));
  selfcheck();
  window.watchout = S; // console inspection
})();
