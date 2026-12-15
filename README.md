# Spotter — Weather-Aware Truck Routing

A full-stack **React 19 + Django 5.2** application that helps commercial truck drivers evaluate and choose the safest truck-legal route based on **weather forecasts, cargo load weight, and travel time**.

---

## Architecture Overview

- **Frontend (`frontend/`)**: React 19, Vite 8, Tailwind CSS, and **MapLibre GL JS** (`maplibre-gl`) for WebGL vector route rendering, color-coded checkpoint inspection popups, and a **0–48 hour corridor weather heatmap** slider with zero network calls during scrubbing or playback.
- **Backend (`backend/`)**: Django 5.2 managed with `uv` (Python 3.10), cleanly separated into domain services:
  - `routing/services/geocoding.py` — Photon autocomplete + Nominatim fallback with caching.
  - `routing/services/router.py` — Truck-aware routing (`costing: "truck"`, `alternates: 2`) via Valhalla with `polyline6` decoding, geometry validation, deduplication, and maneuver-level segment durations.
  - `routing/services/sampling.py` — Exact `10 / 25 / 50` mile checkpoint interpolation with non-decreasing UTC ETAs and zero double-counting of destination distance.
  - `routing/services/weather.py` — Batched Open-Meteo hourly forecasts with runtime `hourly_units` verification (`cm -> inch` snowfall conversion), departure-window validation, and explicit `Unavailable` status for missing/out-of-horizon timestamps.
  - `routing/services/risk.py` — Exact assessment weather & load-weight rules, distance-weighted average risk, weather coverage eligibility (`MIN_WEATHER_COVERAGE_PCT`), destination endpoint hazard checks, and route recommendation ranking.
  - `routing/services/heatmap.py` — Adaptive corridor spatial grid covering all returned routes across 49 hourly frames (`0h..48h`).

---

## Risk, Load Weight & Recommendation Rules

### Weather Thresholds
| Condition | Low | Moderate | High | Severe | No Travel |
|---|---|---|---|---|---|
| **Wind** | `< 25 mph` | `25 – <35 mph` | `35 – <45 mph` | `45 – <55 mph` | `>= 55 mph` |
| **Rain** | `< 0.10 in/hr` | `0.10 – <0.25` | `0.25 – <0.50` | `0.50 – 1.00` | `> 1.00 in/hr` |
| **Snow** | `< 0.50 in/hr` | `0.50 – <1.00` | `1.00 – <2.00` | `2.00 – 3.00` | `> 3.00 in/hr` |

### Load-Weight Rules (Cargo Weight)
- **Wind `>= 55 mph`** -> **No Travel** for any load.
- **Wind `45 – <55 mph` + cargo `> 30,000 lb`** -> **No Travel**.
- **Wind `35 – <45 mph` + cargo `> 40,000 lb`** -> **Severe**.

> **Cargo Load Weight vs. Gross Vehicle Weight (GVW)**: The assessment specifies cargo `load_weight` for the wind/load risk rules and does not specify a truck tare weight. For Valhalla's `costing_options.truck.weight` (bridge/road weight limits), the backend adds a configurable assumed tare weight (`TRUCK_TARE_WEIGHT_LB`, default `35,000 lb`).

### Route Recommendation & Safety Policies
1. **Safety & Coverage Eligibility**: A route is eligible only when `no_travel_miles == 0`, the destination endpoint has no `No Travel` hazard (`0.0` segment miles, tracked separately), and `weather_coverage_pct >= MIN_WEATHER_COVERAGE_PCT` (default `80%`).
2. **Unavailable Weather**: Missing or out-of-horizon weather is classified as `Unavailable` (never `Low` Risk), and routes with `< 100%` coverage are never labeled fully verified safe.
3. **Assessment Ranking Priority** (among eligible routes):
   1. Fewest **Severe** miles
   2. Fewest **High** miles
   3. Lowest distance-weighted **average risk**
   4. Shortest **travel time**

---

## Local Setup & Running

### Prerequisites
- Python `>= 3.10` and `uv`
- Node.js `>= 20` and `npm`

### 1. Backend
```bash
cd backend
uv sync
uv run python src/manage.py runserver 8000
```

### 2. Frontend
```bash
cd frontend
npm install
npm run dev
```
Open `http://localhost:5173` (Vite proxies `/api/*` to `http://127.0.0.1:8000`).

---

## Verification & Testing

### Backend Automated Tests (`pytest`)
```bash
cd backend
uv run pytest -v
```
Covers exact boundary values (`25/35/45/55` mph wind, `0.10/0.25/0.50/1.00` rain, `0.50/1.00/2.00/3.00` snow, `30,000/40,000 lb` load), recommendation tie-breakers, `No Travel` & destination endpoint gating, weather coverage policy, `10/25/50` mi sampling & non-decreasing ETAs, Open-Meteo unit/horizon handling, and API validation.

### Frontend Lint & Build
```bash
cd frontend
npm run lint
npm run build
```

---

## API Endpoints
- `GET /api/health/` — Service health, configured providers, and active policy thresholds.
- `GET /api/geocode/?q=<query>` — Location autocomplete suggestions.
- `POST /api/routes/analyze/` — Analyzes up to 3 truck-legal routes, checkpoint ETAs/weather/risk, recommendation, and 49-frame (`0–48h`) corridor heatmap.

---

## Public API Limitations & Production Configuration
The default zero-key stack uses public demo endpoints (`valhalla1.openstreetmap.de`, `photon.komoot.io`, `nominatim.openstreetmap.org`, `api.open-meteo.com`). These public endpoints do not guarantee production SLAs and may rate-limit high request volumes:
- **Valhalla Public Demo Distance Cap**: `valhalla1.openstreetmap.de` enforces a `1,500 km (~932 mile)` maximum path distance limit per request for `costing="truck"`. For longer cross-continental corridors, configure `VALHALLA_BASE_URL` to a self-hosted or commercial Valhalla instance.
- **Open-Meteo Quota & Fallback**: Open-Meteo enforces a daily weighted API request limit per IP; the backend minimizes usage via dynamic `forecast_days`, spatial deduplication, and caching, and falls back to **MET Norway (`api.met.no`)** if Open-Meteo returns HTTP `429`.

All provider URLs, timeouts, cache TTLs, and domain thresholds can be overridden via environment variables (see `backend/.env.example` and `frontend/.env.example`).

For corridors with limited highway alternatives, Valhalla may return 1 or 2 genuinely distinct truck-legal routes; the app displays those valid routes transparently rather than falling back to non-truck car routing or manufacturing artificial detours.
