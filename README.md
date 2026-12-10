# Weather-aware truck routing

A full-stack assessment project that compares three candidate truck routes using checkpoint weather, load-aware risk rules, and a safety-first recommendation. The frontend is React + Vite + Leaflet; the backend is Django. It is designed to run in **demo mode immediately**, then switch to live routing and weather services with a server-side OpenRouteService key.

## Start locally (Windows PowerShell)

1. Open two terminals in this folder.
2. Backend terminal:

   ```powershell
   cd backend
   python -m venv .venv
   .\.venv\Scripts\Activate.ps1
   pip install -r requirements.txt
   $env:DEMO_MODE="true"
   python manage.py runserver
   ```

3. Frontend terminal:

   ```powershell
   cd frontend
   npm install
   npm run dev
   ```

4. Open [http://localhost:5173](http://localhost:5173). The demo uses real geocoding, synthetic illustrative route alternatives, and a clearly labeled simulated forecast. Do not present demo weather or routes as operational guidance.

## Run the hosted stack locally with Docker

Copy `.env.example` to `.env`, then run:

```powershell
docker compose up --build
```

Open [http://localhost:8080](http://localhost:8080). For live data, set `ORS_API_KEY` in `.env` and set `DEMO_MODE=false`. Keep credentials on the backend and out of the frontend bundle and GitHub. OpenRouteService account access and limits apply. Open-Meteo is used for geocoding and forecast weather.

## Providers and endpoints

- `GET /api/health` reports the configured mode.
- `GET /api/geocode?q=Chicago%2C%20IL` searches a place.
- `POST /api/analyze` accepts `{ origin, destination, departure, loadLb, spacingMiles }` and returns three route geometries, checkpoint ETA/weather/risk details, route summaries, ranking, and assumptions.
- Open-Meteo geocoding resolves place names. Open-Meteo Forecast supplies hourly wind speed, rain, and snowfall. Forecast responses are batched by coordinates and cached briefly in process memory.
- OpenRouteService `driving-hgv` supplies candidate routes and alternatives when `ORS_API_KEY` is configured.
- OpenStreetMap tiles provide the base map; Leaflet renders the routes, checkpoint markers, and forecast risk colors.

## Assessment logic

- Sample the selected interval of 10, 25, or 50 road miles, including the destination.
- Estimate each ETA proportionally from the routing provider's route distance and total duration. This limitation is included in the API response and UI assumptions.
- Convert Open-Meteo wind to mph, rain to inches/hour, and snow from cm/hour to inches/hour before classification.
- Classify wind, rain, and snow with the brief's threshold boundaries. The most severe condition at a checkpoint wins; any load override applies to wind before the overall risk is selected.
- Aggregate category miles by the distance represented by each checkpoint. Calculate average risk from Low=0 through No Travel=4.
- Treat routes with No Travel miles as ineligible for recommendation when any route is safe. Among eligible routes, rank by Severe miles, High miles, average risk, then travel time. If all routes contain No Travel miles, show no safe recommendation.
- The heatmap slider is relative to departure, from hour 0 through hour 48. The checkpoint table and route ranking use each checkpoint's estimated arrival time.

The assignment does not specify how to combine multiple weather hazards, the average-risk scale, or how No Travel should rank. These implementation choices are returned in the response and shown under **How it works** so they can be explained during the walkthrough.

## Suggested walkthrough (5–10 minutes)

1. Explain the inputs, route sampling interval, and provider architecture.
2. Run a trip and show the three alternatives, distance/time, and recommendation.
3. Open a checkpoint popup and compare its ETA with wind/rain/snow risk.
4. Change the forecast slider and describe the map's departure-relative heatmap.
5. Change load or checkpoint spacing and run again to demonstrate load-aware rules and sampling.
6. Open **How it works** to explain the aggregation, safety gate, ETA estimate, unit conversions, and demo/live distinction.

## Deploy

The included Docker Compose stack serves the static React app through Nginx and proxies `/api/` to Django. A hosted deployment should build these two images, expose the frontend service, supply `ORS_API_KEY`, `DJANGO_SECRET_KEY`, `ALLOWED_HOSTS` and `CORS_ALLOWED_ORIGINS` through the hosting platform's secret/configuration settings, and set `DEMO_MODE=false` for real routing. Do not commit `.env` or provider secrets.

