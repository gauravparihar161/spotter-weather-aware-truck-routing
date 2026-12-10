# Spotter: Weather-Aware Truck Routing

Spotter helps a truck driver compare road routes using checkpoint weather, load-aware risk rules, travel time, and a safety-first recommendation. It is a full-stack assessment project built with React, Django, Leaflet, and third-party routing and forecast APIs.

## Features

- Enter an origin, destination, departure time, and truck load.
- Request truck-accessible road routes from Valhalla, or use OpenRouteService `driving-hgv` when an API key is configured.
- Compare route distance, provider ETA, weather risk, and safety ranking.
- Sample checkpoints at 10, 25, or 50 road-mile intervals, including the destination.
- Show forecast wind, rain, and snow at estimated checkpoint arrival times.
- Explore a 0-48 hour weather heatmap along the selected corridor.
- Apply the assessment's load-aware wind rules and explain scoring assumptions in the UI.

The routing provider may return fewer than three alternatives for some trips. Spotter displays only routes it actually receives and tells the user when fewer than three are available.

## Technology

- Frontend: React 19, Vite, Leaflet, React-Leaflet
- Backend: Python 3.12, Django 5.2, Gunicorn
- Routing: Valhalla truck profile by default; optional OpenRouteService `driving-hgv`
- Geocoding and weather: Open-Meteo
- Map tiles: OpenStreetMap
- Deployment: Docker Compose, Nginx reverse proxy

## Run locally

Prerequisites: Python 3.12, Node.js 22 or newer, and internet access.

### Backend

In PowerShell, from the project root:

```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
python manage.py runserver
```

### Frontend

Open another PowerShell terminal in the project root:

```powershell
cd frontend
npm ci
npm run dev
```

Open [http://localhost:5173](http://localhost:5173). In development, Vite proxies `/api` requests to Django at `http://127.0.0.1:8000`.

## Configure providers

Valhalla and Open-Meteo are used by default. No API key is required for the default configuration, though the public services have their own availability and usage limits.

To use OpenRouteService instead:

1. Copy `.env.example` to `.env` in the project root.
2. Set `ORS_API_KEY` to your server-side key.
3. Keep the key out of the frontend and never commit `.env`.

The backend reads `ORS_API_KEY`, `VALHALLA_ROUTE_URL`, `DJANGO_SECRET_KEY`, `DEBUG`, `ALLOWED_HOSTS`, and `CORS_ALLOWED_ORIGINS` from its environment.

## API

- `GET /api/health` reports backend status and routing provider.
- `GET /api/geocode?q=Chicago%2C%20IL` geocodes a place name.
- `POST /api/analyze` analyzes a trip. Its JSON body accepts `origin`, `destination`, timezone-aware `departure`, `loadLb`, and `spacingMiles`.

Input constraints: load must be 1-100,000 lb; checkpoint spacing must be 10, 25, or 50 miles; departure must be from the current time through the next 14 days.

## Assessment rules and assumptions

- The highest checkpoint classification across wind, rain, and snow becomes the overall checkpoint risk.
- Wind thresholds are Low below 25 mph, Moderate at 25-34, High at 35-44, Severe at 45-54, and No Travel at 55 mph or above.
- Load overrides: at 45-54 mph, loads above 30,000 lb become No Travel; at 35-44 mph, loads above 40,000 lb become Severe.
- Rain and snow use the assignment thresholds. Where adjacent bands share an endpoint, Spotter assigns that endpoint to the lower band.
- Route summaries aggregate risk miles and calculate average risk using Low=0 through No Travel=4, weighted by checkpoint distance.
- Routes with No Travel miles are excluded from recommendation when a route without No Travel miles exists. Remaining routes are ranked by Severe miles, High miles, average risk, then provider travel time.
- Checkpoint ETAs are proportional estimates based on the routing provider's total duration and distance.
- The forecast slider is relative to departure and covers hours 0-48.

Provider ETAs are map-based estimates, not guaranteed travel times or bus schedules. They may not account for local stops, live traffic, closures, or all road delays. Forecasts can differ from observed conditions.

## Run with Docker Compose

Install Docker Desktop, then copy `.env.example` to `.env`. Replace `DJANGO_SECRET_KEY` with a unique secret before starting. For a hosted domain, set `ALLOWED_HOSTS` and `CORS_ALLOWED_ORIGINS` to the deployment's host and origin. Then run:

```powershell
docker compose up --build
```

Open [http://localhost:8080](http://localhost:8080). Nginx serves the production frontend and proxies `/api/` to Django. Compose waits for the backend health check before starting the frontend.

For a hosted deployment, provide `DJANGO_SECRET_KEY`, `DEBUG=false`, `ALLOWED_HOSTS`, and `CORS_ALLOWED_ORIGINS` using the hosting platform's environment/secret settings. Add `ORS_API_KEY` only if using OpenRouteService. Do not commit `.env` or provider credentials.

## Verification

```powershell
# Backend configuration check
cd backend
python manage.py check

# Frontend production build
cd ..\frontend
npm ci
npm run build
```

## Suggested assessment walkthrough (5-10 minutes)

1. Describe the origin, destination, departure, load, and checkpoint interval controls.
2. Run a corridor that returns three routes and compare distance, ETA, and weather risk.
3. Explain that the provider may return fewer than three alternatives on other corridors.
4. Select a checkpoint and show its estimated arrival time and wind/rain/snow values.
5. Move the heatmap slider and explain its 0-48 hour departure-relative forecast.
6. Change load or checkpoint interval and explain the safety ranking and documented assumptions.

A Minneapolis, MN to Chicago, IL trip returned three routes in the tested assessment demo. Provider results can change; verify the route count and forecast before recording a walkthrough.
