# TRACE — Telemetry & Race Analysis for Competitive Engineering

**Compare recorded Formula 1 laps through timing, telemetry and estimated-distance views.**

[Open the live TRACE application](https://trace-seven-rho.vercel.app/) · [Check backend health](https://trace-0krh.onrender.com/api/health) · [Browse the source](https://github.com/thearnavjain/TRACE)

[![Next.js 15](https://img.shields.io/badge/Next.js-15-black?logo=next.js&logoColor=white)](https://nextjs.org/docs) [![React 19](https://img.shields.io/badge/React-19-149eca?logo=react&logoColor=white)](https://react.dev/) [![TypeScript 5](https://img.shields.io/badge/TypeScript-5-3178c6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/docs/) [![FastAPI](https://img.shields.io/badge/FastAPI-Python-009688?logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com/)

TRACE helps F1 fans and engineers explore recorded session data: choose an event, session, two drivers and their laps, then compare lap timing and telemetry from three distinct perspectives.

## Screenshots

These genuine application captures show the dashboard and the core comparison workflow.

![TRACE dashboard introduction](docs/screenshots/dashboard.png)

*The TRACE wordmark and historical-comparison introduction.*

![VER and ALO candidate-lap comparison at 2023 Monaco qualifying](docs/screenshots/driver-comparison.png)

*Recorded candidate laps, sector times, telemetry summaries and the lap-time explanation.*

![Elapsed-time speed graph and nearest-sample inspector](docs/screenshots/telemetry-trace.png)

*The velocity-time view, its scrubber and the returned telemetry samples nearest the selected elapsed time.*

![Plain-English lap-time and speed-gap insights](docs/screenshots/comparison-insights.png)

*Evidence behind the lap-time delta and an elapsed-time speed-gap observation.*

> **Capture note:** These screenshots predate the Circuit Position and DAT panels. They still show the dashboard, driver cards, velocity-time inspector and insights, but not the complete current workspace. A refreshed gallery should add a full comparison view showing all three panels and a closer view of the DAT graph.

## What TRACE does

TRACE turns recorded Formula 1 session data into an explorable driver comparison. Its workflow is:

1. Choose a season and an event returned by OpenF1.
2. Choose a session within that event.
3. Select two drivers who participated in that session.
4. Use automatic candidate laps or choose eligible laps individually.
5. Compare timing and inspect the telemetry views.

The goal is to make the data easier to inspect and explain while keeping the limits of each comparison visible.

## Features

### Lap and driver comparison

- Discover meetings and sessions from provider metadata; session keys keep sessions distinct even when they share a venue.
- Select participating drivers and see available lap numbers, times and sectors.
- Keep automatic candidate selection or choose a selectable lap for each driver.
- Compare recorded lap and sector times. The signed lap-time delta is **Driver B minus Driver A**: a negative value means Driver B's selected recorded lap is shorter.
- Review concise explanations based on the selected response data.

These are candidate laps under TRACE's timing and pit-out eligibility rules. OpenF1 does not establish official lap validity or personal-best status.

### Velocity versus elapsed time

The velocity-time graph plots both drivers' recorded speed in km/h against elapsed time from the first returned car-data sample in each driver's trace. Its slider and sample inspector are independent of the other graph controls. At a selected time, TRACE shows each driver's nearest returned sample and the available timestamp, speed, throttle, brake, gear and RPM fields.

Elapsed-time offsets are not circuit positions or synchronized wall-clock times. The inspector reports the samples it actually selected and does not fill missing readings with invented values.

### Circuit Position

This view reconstructs paths from OpenF1's recorded location samples. The two traces share a display coordinate space and uniform scale; the underlying X/Y units are unknown. An independent elapsed-time slider moves both drivers' markers and shows their nearest available location samples.

Markers require a sample within 0.20 seconds of the selected offset. Path gaps greater than 0.50 seconds are drawn as breaks. The view is an approximate visualization of recorded coordinates, not an official circuit map, measured track distance, exact tyre position or proof that the drivers were at the same physical point.

### Estimated Distance-Aligned Telemetry (DAT)

DAT plots speed against an **estimated distance from the provider-reported lap start**. TRACE converts speed from km/h to m/s and integrates consecutive readings with the trapezoidal rule. It aligns the two speed traces on a shared 25-metre reporting grid and provides an independent distance scrubber, two speed readouts and the **Driver B minus Driver A** speed difference.

The shared range uses only distance supported by valid bracketing samples from both drivers. Speed between those samples is linearly interpolated; TRACE does not extrapolate beyond them or bridge unsupported gaps. A gap over 0.50 seconds, invalid speed, ambiguous duplicate timestamp or other unusable interval breaks continuity. Later samples whose cumulative distance from lap start is unknown are not concatenated to the anchored trace. Initial and final boundary estimates use the nearest recorded speed only for intervals no longer than 0.50 seconds, are reported separately and do not create synthetic plotted samples.

DAT reports available, partial or unavailable coverage. The grid spacing is an interpolation/reporting interval, not the measurement resolution. The result is **estimated distance**, not independently verified physical circuit distance; equal estimated distances do not guarantee the same circuit position or racing line.

### Independent controls and unavailable states

The velocity-time, Circuit Position and DAT visualizations each have their own slider. Moving one does not move the selected value in the other two. Missing location or distance data is shown as unavailable or partial; a failure in optional visualization data does not replace the existing lap-time and velocity comparison with fabricated values.

## Architecture

The browser uses the Next.js comparison workspace to request metadata and a comparison from FastAPI. The backend's OpenF1 adapter validates and normalizes provider records. Comparison orchestration selects the requested candidate laps, processes the original car-data samples and builds the typed response. Circuit-position reconstruction and DAT are optional processing paths; DAT reuses the car-data already fetched for the comparison.

```mermaid
flowchart LR
  U[Browser and three graph controls] --> N[Next.js App Router workspace]
  N -->|sessions, drivers, laps, compare| F[FastAPI routes]
  F --> A[OpenF1 historical adapter]
  A -->|validated REST requests| O[OpenF1]
  O -->|metadata, lap timing, car data, location| A
  A --> C[Comparison orchestration]
  C --> L[Lap selection and timing]
  C --> V[Velocity telemetry and insights]
  C --> P[Circuit-position processing]
  C --> D[Distance integration and alignment]
  L --> R[Typed comparison response]
  V --> R
  P --> R
  D --> R
  R --> N
```

### Repository layout

~~~text
TRACE/
├── backend/
│   ├── app/api/                 FastAPI discovery and comparison routes
│   ├── app/services/            OpenF1, selection, insight and graph processing
│   ├── scripts/                 Opt-in provider validation tools
│   └── tests/                   Offline backend tests
├── frontend/
│   ├── src/app/                 Next.js App Router
│   ├── src/components/          Comparison workspace and visualizations
│   └── src/lib/                 Frontend API response types
├── docs/
│   ├── data-validation.md       Provider findings and DAT methodology
│   └── screenshots/             Genuine application captures
├── data/cache/                  Ignored FastF1 diagnostic cache
├── .env.example                 Safe local configuration examples
└── README.md
~~~

## API reference

The deployed API is at [trace-0krh.onrender.com](https://trace-0krh.onrender.com); its interactive schema is available at [/docs](https://trace-0krh.onrender.com/docs).

| Method and route | Purpose and parameters | Response |
| --- | --- | --- |
| GET **/api/health** | Lightweight process health check; no OpenF1 request. | Service status. |
| GET **/api/sessions?year=2024** | Discover meetings and nested sessions for a year. | Year, source and meetings with stable meeting/session keys and display metadata. |
| GET **/api/drivers?session_key=9586** | List drivers returned for the selected session. | Session key and driver identifiers, numbers, names and teams where available. |
| GET **/api/laps?session_key=9586&driver_a=VER&driver_b=NOR** | Retrieve timing-only candidate-lap options for the selected session and drivers. | Selection policy, validity note, lap/sector times, pit-out indicator and selectability. Does not fetch telemetry. |
| GET **/api/compare?session_key=9586&driver_a=VER&driver_b=NOR** | Compare two drivers in a session. Add optional **lap_a** and **lap_b** positive lap numbers for manual selection. | Session, driver and lap summaries, signed delta, timestamped telemetry, insights, circuit position and optional **estimated_distance_comparison**. |

The comparison route prefers **session_key**. For compatibility, it also accepts **year**, **event** and **session** together when no session key is provided. The event/session combination must resolve unambiguously. A known example with explicit lap choices is:

~~~http
GET https://trace-0krh.onrender.com/api/compare?session_key=9586&driver_a=VER&driver_b=NOR&lap_a=11&lap_b=11
~~~

Invalid query parameters and unavailable or ambiguous lap choices return client errors. Missing sessions, drivers or laps return not-found errors. Provider rate limits are returned as HTTP 429 with Retry-After when supplied; provider access, transport and invalid-response failures are surfaced as gateway errors rather than successful empty comparisons. The health response only confirms that FastAPI responds; it does not confirm that OpenF1 is available.

## Technology

| Area | Implementation |
| --- | --- |
| Frontend | Next.js 15 App Router, React 19, TypeScript 5, responsive CSS and hand-built SVG visualizations. |
| Backend | Python, FastAPI, Pydantic response schemas and Uvicorn. |
| Active historical provider | OpenF1 REST API, accessed through a typed, validating HTTPX adapter. |
| Optional historical diagnostics | FastF1, with pandas and NumPy for its separate validation tooling. FastF1 is not used by the current comparison endpoints. |
| Tests and tooling | pytest, HTTPX, ESLint and TypeScript compiler. |

The graphs are rendered with the application's SVG and CSS; the frontend does not depend on a charting library. Runtime and development dependencies are declared in **frontend/package.json** and **backend/requirements.txt**. There is no database or application cache in the current comparison workflow. FastF1's local diagnostic cache is ignored under **data/cache/**.

## Run locally

Prerequisites: Git, Python 3.10 or newer, and Node.js 20 or newer (recommended for the Next.js 15 toolchain). Install dependencies from their respective project directories. The backend and frontend run in separate terminals.

### Windows PowerShell

**Terminal 1 — backend**

~~~powershell
Set-Location D:/TRACE/backend
python -m venv .venv
& "$PWD/.venv/Scripts/Activate.ps1"
python -m pip install -r requirements.txt
$env:FRONTEND_ORIGIN = "http://localhost:3000"
python -m uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
~~~

**Terminal 2 — frontend**

~~~powershell
Set-Location D:/TRACE/frontend
npm ci
$env:NEXT_PUBLIC_API_URL = "http://127.0.0.1:8000"
npm run dev
~~~

Open [http://localhost:3000](http://localhost:3000). Check the backend at [http://127.0.0.1:8000/api/health](http://127.0.0.1:8000/api/health); browse its local API schema at [http://127.0.0.1:8000/docs](http://127.0.0.1:8000/docs).

### macOS and Linux

Create the virtual environment and start the backend in one terminal:

~~~bash
cd /path/to/TRACE/backend
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
export FRONTEND_ORIGIN="http://localhost:3000"
python -m uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
~~~

Install and start the frontend in another terminal:

~~~bash
cd /path/to/TRACE/frontend
npm ci
export NEXT_PUBLIC_API_URL="http://127.0.0.1:8000"
npm run dev
~~~

The root **.env.example** documents the variable names and safe local examples; it is a template and is not automatically loaded by either development server. PowerShell and shell commands above set the values for their current terminal processes.

## Configuration

| Variable | Service | Purpose | Example |
| --- | --- | --- | --- |
| **NEXT_PUBLIC_API_URL** | Next.js frontend | Public base URL used by browser requests to FastAPI. It is part of the browser bundle and is not a secret. | Local: **http://127.0.0.1:8000** · Production: **https://trace-0krh.onrender.com** |
| **FRONTEND_ORIGIN** | FastAPI backend | One allowed frontend CORS origin, with scheme and hostname only. | Local: **http://localhost:3000** · Production: **https://trace-seven-rho.vercel.app** |

For local development, the backend already allows localhost and 127.0.0.1 on port 3000. In deployment, set the exact HTTPS frontend origin in Render and the backend base URL in Vercel. Do not put credentials or private values in frontend variables.

## Deployment

TRACE is deployed as two services:

- **Frontend:** [Vercel application](https://trace-seven-rho.vercel.app/), with the project root set to **frontend**.
- **Backend:** [Render API](https://trace-0krh.onrender.com), with the service root set to **backend**. The service uses **pip install -r requirements.txt** to build and **uvicorn app.main:app --host 0.0.0.0 --port $PORT** to start; its health-check route is **/api/health**.

The Vercel frontend uses **NEXT_PUBLIC_API_URL=https://trace-0krh.onrender.com**. Render's **FRONTEND_ORIGIN** should match the frontend's HTTPS origin exactly. The dashboard configuration is maintained by the hosting services; this repository does not include a render.yaml or vercel.json deployment manifest. The current Render plan is not recorded in the repository, so this README makes no plan-specific cold-start claim.

## Data methodology and limitations

- **Candidate laps:** Automatic selection chooses the fastest returned lap with a finite total time, finite values for all three sectors and explicit **is_pit_out_lap=false**. Manual selection applies the same timing and pit-out requirements and also requires a unique lap number and timezone-aware start timestamp. These rules determine TRACE eligibility only; they do not establish official lap validity, a clean lap or personal-best status.
- **Lap-time delta:** Always Driver B minus Driver A. Negative means B's recorded candidate lap time is shorter; positive means A's is shorter; zero means equal.
- **Velocity-time comparison:** Each driver's elapsed-time origin is that driver's first returned car-data timestamp. Selected readings are nearest returned samples; the speed-gap insight is limited to the shared elapsed-time range and a 0.150-second maximum separation. It is a heuristic, not a same-position comparison or causal explanation.
- **Circuit Position:** Approximate OpenF1 X/Y points are shown in one display coordinate space. Their physical units are unknown. Position is sampled within 0.20 seconds, and path gaps greater than 0.50 seconds remain disconnected. The graph is neither an official circuit map nor a calibrated distance source.
- **DAT:** Trapezoidal integration uses recorded speed and timestamps, with the provider-reported lap start as estimated distance zero. Boundary estimates are limited to 0.50 seconds and reported separately. The 25-metre grid is a reporting interval; speeds are interpolated only between valid brackets and never extrapolated. Invalid intervals split coverage; later segments with unknown lap-start offset are not joined. Physical distance has no independent validation.
- **Provider behavior:** The OpenF1 client uses a 20-second request timeout (5 seconds to connect), spaces requests by at least 2.1 seconds and performs at most one bounded 429 retry when Retry-After can be respected. A comparison fetches location data for both drivers; location failure can leave that panel unavailable while timing and velocity data remain usable. DAT reuses the fetched car data and adds no provider request. No application cache or database is configured.
- **Freshness and availability:** OpenF1 does not provide source-freshness metadata in the comparison response. The displayed retrieval time is when TRACE assembled the response, not when each provider measurement was taken. Provider access, sampling density, incomplete records and rate limits can make data unavailable or partial.
- **FastF1 diagnostic status:** FastF1 is a separate diagnostic adapter, not the source used by the app's comparison API. The recorded FastF1 3.8.3 probe received HTTP 401 from Formula 1's primary archived session feed and HTTP 404 from the FastF1 mirror; no session timing or telemetry was retrieved. This access issue has not been reverified. Details are in the [data-validation record](docs/data-validation.md).
- **Redistribution:** OpenF1 supplies the historical data; TRACE does not assess or guarantee downstream redistribution rights. Review the provider's current terms before redistributing data.

See **docs/data-validation.md** for captured provider evidence, DAT examples from Monza and Silverstone, offline test coverage and remaining uncertainties.

## Testing

These are the commands configured in the repository. Backend tests use mocked provider responses and offline fixtures; they do not depend on live OpenF1. This project does not include an automated browser-interaction suite.

~~~powershell
# Backend — run from D:/TRACE/backend after creating and activating .venv
python -m pytest -q
python -m compileall -q app scripts tests

# Frontend — run from D:/TRACE/frontend
npm run lint
npm run typecheck
npm run build
~~~

## Project status

**Status: Complete — TRACE v1.0.0 has been released.** Development is concluded, and this release represents the final accepted project version.

- **Release:** [TRACE v1.0.0 — Project Complete](https://github.com/thearnavjain/TRACE/releases/tag/v1.0.0)
- **Tag:** `v1.0.0` (annotated; targets the final commit).
- **Final commit:** [`b53d3c0cc6593e669d5a306d2cd01867632a5e81`](https://github.com/thearnavjain/TRACE/commit/b53d3c0cc6593e669d5a306d2cd01867632a5e81).
- **Repository state at release:** Local `main` matched `origin/main`, and the working tree was clean.

No further feature development is planned.

## Acknowledgements

TRACE uses [OpenF1](https://openf1.org/docs/) for historical Formula 1 data. The project also uses [Next.js](https://nextjs.org/docs), [React](https://react.dev/), [TypeScript](https://www.typescriptlang.org/docs/), [FastAPI](https://fastapi.tiangolo.com/), [Uvicorn](https://www.uvicorn.org/), [HTTPX](https://www.python-httpx.org/), [Pydantic](https://docs.pydantic.dev/), [FastF1](https://docs.fastf1.dev/), [pandas](https://pandas.pydata.org/docs/) and [NumPy](https://numpy.org/doc/stable/).

TRACE is an independent project. It is not affiliated with or endorsed by Formula 1, the FIA or any racing team.
