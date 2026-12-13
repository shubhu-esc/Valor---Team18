# Watchout — security notes

This records what was reviewed, what was changed and what is still unverified. **It does not claim the app is secure or risk-free.** Review date: 2026-12-13.

## Threat model
- **Assets:** the integrity of published environmental data; users' Site Planner entries (plot size, location, notes); availability of the API; reputation with upstream providers (rate limits, terms).
- **Actors:** anonymous internet users, including automated scanners; a malicious or broken upstream response; tampered input files in `data/`.
- **Out of scope for this prototype:** authenticated users (there are none), write operations (the API is read-only), and multi-tenant data.

## Design decisions
- **No accounts, no login, no secrets.** All providers are key-free. There is no weak login to attack. `.env.example` lists only non-secret settings.
- **Read-only API.** Any method other than GET, HEAD or OPTIONS returns 405.
- **Plot data stays in the browser.** The Site Planner never sends plot details anywhere. Reports are built locally and printed or downloaded only on a user click. Only the city id reaches the server (in the URL).
- **No heavy work in request handlers.** Satellite, land-cover and OSM processing run as offline scripts. The server serves validated files and a cached weather proxy.
- **SSRF:** the backend makes outbound requests to one fixed URL only (`https://api.open-meteo.com/v1/forecast`). Coordinates come from `data/cities.json`, never from the request. Redirects are not followed.

## Controls in place (reviewed and tested)
| Area | Control | Where | Test |
|---|---|---|---|
| Input validation | city id must exist in config (`^[a-z][a-z0-9-]{0,39}$`, then lookup); paths built only from config ids | `backend/data.py` | `test_unknown_city_and_traversal` |
| Path exposure | only `web/` is mounted; `data/`, `backend/`, `scripts/`, `.env*`, `var/` are not served | `backend/main.py` | same test |
| Data validation | each grid is checked at startup (cell count, ids, finite values within physical ranges, layer metadata); invalid grids are not served; missing stays null | `backend/data.py`, `backend/validate.py` | `test_cities_and_every_grid_valid` |
| Upstream limits | 10 s timeout, 1 retry, 2 MB response cap, JSON shape check, global outbound budget (20/min), per-key lock, SQLite cache with TTL | `backend/weather.py` | offline test |
| Rate limiting | per-IP sliding window on `/api/*` (120/min) → 429 JSON | `backend/main.py` | manual |
| Errors | JSON errors with no tracebacks, paths or exception text; docs disabled in production | `backend/main.py` | `test_unknown_api_is_json_404` |
| Headers | CSP (`default-src 'self'`, `script-src 'self'`, tiles only from `tile.openstreetmap.org`, `frame-ancestors 'none'`), nosniff, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin` (OSM tile servers require a Referer; only the origin is sent, never the path or query), Permissions-Policy, COOP; HSTS in production | `backend/main.py` | `test_read_only_and_headers` |
| CORS | explicit allowlist (default: localhost:8000 only), GET only, no credentials | `backend/config.py` | `test_cors_only_allowlisted` |
| HTML injection | all OSM names, user text, search results and report fields go through `esc()`; no inline scripts or handlers; CSP blocks inline script | `web/*.js` | planner check with `<img onerror>` label (rendered as text) |
| Supply chain | Leaflet 1.9.4 and osmtogeojson vendored (Leaflet hashes match its published SRI); Python dependencies pinned in `requirements*.txt` | `web/vendor/` | hashes in DATA.md |
| Data minimisation | OSM snapshots reduced to an allow-list of tags. Phone numbers, emails, contact persons and addresses were removed, even though they are public in OSM. | `scripts/fetch_osm.py` | tag inventory after sanitising |
| Secrets | searched code, data, docs and the manifest: no keys or tokens. Planetary Computer SAS tokens are anonymous, short-lived, used only in the processing script and never written to data. | — | grep |

## Deployment
1. Set `WATCHOUT_ENV=production` and `WATCHOUT_ALLOWED_ORIGINS=https://<your-origin>`.
2. Run uvicorn behind an HTTPS reverse proxy (Caddy or nginx) bound to localhost. Pass the client IP correctly (`--proxy-headers --forwarded-allow-ips=<proxy ip>`), or the rate limit applies to the proxy as a whole.
3. Make `data/` read-only for the service user; `var/` is the only writable directory.
4. Respect provider terms. The Open-Meteo free API is for non-commercial use (under 10,000 calls a day); commercial use needs their paid plan. OSM tile usage policy: heavy production traffic needs your own tile server or a provider.

## GitHub Pages deployment (static)
- No backend runs. Pre-built JSON is served by GitHub, and weather requests go from the visitor's browser straight to `api.open-meteo.com`, so Open-Meteo sees visitors' IP addresses (as with any third-party API).
- A `<meta>` Content-Security-Policy restricts scripts to the site itself and network calls to the site plus `api.open-meteo.com`. `frame-ancestors` and HSTS cannot be set from a meta tag; GitHub Pages serves HTTPS.
- Rate limiting, JSON error handling and server headers from `backend/main.py` do not apply there.

## Known risks / not verified
- Rate limiting is in-memory and per process. It does not protect a multi-worker deployment and is not a DDoS defence.
- `style-src 'unsafe-inline'` is allowed because Leaflet and the app set inline style attributes.
- No automated dependency vulnerability scan (for example pip-audit) was run. The Leaflet and osmtogeojson versions were not audited beyond their hashes.
- Not reviewed: TLS configuration, reverse proxy, OS hardening, log retention. The app writes no request logs of its own; uvicorn access logs include client IPs.
- Browser `localStorage` keeps the selected city and panel width only. Planner entries are not persisted.
- Bundled data are only as trustworthy as the processing scripts and upstream products (see `DATA.md`).
- No penetration test or third-party review has been done.

## Reporting
This is a prototype with no security contact. Do not deploy it publicly without an owner who reviews the points above.
