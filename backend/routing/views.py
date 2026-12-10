import json
import math
from datetime import datetime, timedelta, timezone

import requests
from django.conf import settings
from django.core.cache import cache
from django.http import JsonResponse
from django.views.decorators.http import require_GET, require_POST

from .risk import classify_weather, recommend, summarize_route

SESSION = requests.Session()
USER_AGENT = "SpotterWeatherRoutingAssessment/1.0"


def fail(message, status=400):
    return JsonResponse({"error": message}, status=status)


def utc_datetime(value):
    parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if parsed.tzinfo is None:
        raise ValueError("Departure time must include a timezone offset.")
    return parsed.astimezone(timezone.utc)


def api_get(url, params=None, headers=None):
    response = SESSION.get(url, params=params, headers={"User-Agent": USER_AGENT, **(headers or {})}, timeout=settings.WEATHER_REQUEST_TIMEOUT)
    response.raise_for_status()
    return response.json()


def geocode_location(query):
    data = api_get(settings.OPEN_METEO_GEOCODING_URL, {"name": query, "count": 1, "language": "en", "format": "json"})
    results = data.get("results") or []
    if not results:
        raise ValueError(f"Could not find the location ‘{query}’. Try a city, state, or postal code.")
    found = results[0]
    label = ", ".join([part for part in [found.get("name"), found.get("admin1"), found.get("country")] if part])
    return {"name": label, "lat": float(found["latitude"]), "lon": float(found["longitude"])}


def haversine(a, b):
    lat1, lon1 = math.radians(a[1]), math.radians(a[0])
    lat2, lon2 = math.radians(b[1]), math.radians(b[0])
    dlat, dlon = lat2 - lat1, lon2 - lon1
    h = math.sin(dlat / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin(dlon / 2) ** 2
    return 3958.8 * 2 * math.asin(math.sqrt(h))


def route_distance(coords):
    return sum(haversine(a, b) for a, b in zip(coords, coords[1:]))


def interpolate(a, b, fraction):
    return [a[0] + (b[0] - a[0]) * fraction, a[1] + (b[1] - a[1]) * fraction]


def slice_route(coords, cumulative, start_mile, end_mile):
    def at(mile):
        for idx in range(len(cumulative) - 1):
            if cumulative[idx] <= mile <= cumulative[idx + 1] or idx == len(cumulative) - 2:
                portion = (mile - cumulative[idx]) / max(cumulative[idx + 1] - cumulative[idx], 0.000001)
                return interpolate(coords[idx], coords[idx + 1], min(1, max(0, portion)))
        return coords[-1]
    section = [at(start_mile)]
    section.extend(coords[idx] for idx in range(1, len(coords) - 1) if start_mile < cumulative[idx] < end_mile)
    section.append(at(end_mile))
    return section


def demo_routes(origin, destination):
    # Clearly labeled synthetic alternatives let the reviewer explore the UX without API keys.
    a = [origin["lon"], origin["lat"]]
    b = [destination["lon"], destination["lat"]]
    dx, dy = b[0] - a[0], b[1] - a[1]
    bend_x, bend_y = -dy, dx
    bend_len = math.hypot(bend_x, bend_y) or 1
    bend_x, bend_y = bend_x / bend_len, bend_y / bend_len
    factors = [0.0, 0.10, -0.10]
    results = []
    for index, factor in enumerate(factors):
        mid = [(a[0] + b[0]) / 2 + bend_x * factor * min(abs(dx), 15), (a[1] + b[1]) / 2 + bend_y * factor * min(abs(dy), 10)]
        coords = [interpolate(a, mid, t / 12) for t in range(13)] + [interpolate(mid, b, t / 12) for t in range(1, 13)]
        miles = route_distance(coords)
        speed = [57, 54, 51][index]
        duration = miles / speed * 3600
        results.append({"id": f"demo-{index + 1}", "name": ["Direct corridor", "Northern alternative", "Southern alternative"][index], "coordinates": coords, "distanceMiles": miles, "durationSeconds": duration, "demo": True})
    return results


def live_routes(origin, destination):
    if not settings.ORS_API_KEY:
        raise ValueError("Set ORS_API_KEY to enable live routing, or keep DEMO_MODE=true to preview with clearly marked sample routes.")
    url = "https://api.openrouteservice.org/v2/directions/driving-hgv/geojson"
    payload = {
        "coordinates": [[origin["lon"], origin["lat"]], [destination["lon"], destination["lat"]]],
        "alternative_routes": {"target_count": 3, "share_factor": 0.6, "weight_factor": 1.4},
        "instructions": False,
    }
    response = SESSION.post(url, json=payload, headers={"Authorization": settings.ORS_API_KEY, "User-Agent": USER_AGENT}, timeout=settings.WEATHER_REQUEST_TIMEOUT)
    if response.status_code >= 400:
        raise ValueError(f"Routing provider returned {response.status_code}. Check your OpenRouteService key and truck profile access.")
    features = response.json().get("features") or []
    if len(features) < 3:
        raise ValueError(f"The routing provider returned {len(features)} alternative(s) for this trip; it could not find three routes. Try different endpoints.")
    output = []
    for idx, feature in enumerate(features[:3]):
        summary = feature["properties"]["summary"]
        coords = feature["geometry"]["coordinates"]
        output.append({"id": f"route-{idx + 1}", "name": ["Route A", "Route B", "Route C"][idx], "coordinates": coords, "distanceMiles": summary["distance"] / 1609.344, "durationSeconds": summary["duration"], "demo": False})
    return output


def sample_points(route, spacing, departure, load_lb):
    coords = route["coordinates"]
    lengths = [haversine(a, b) for a, b in zip(coords, coords[1:])]
    cumulative = [0.0]
    for length in lengths:
        cumulative.append(cumulative[-1] + length)
    total = cumulative[-1]
    targets = [float(mile) for mile in range(spacing, int(math.ceil(total)), spacing)]
    if not targets or not math.isclose(targets[-1], total, abs_tol=0.2):
        targets.append(total)
    points = []
    previous = 0.0
    for idx, target in enumerate(targets):
        for seg, length in enumerate(lengths):
            if cumulative[seg] <= target <= cumulative[seg + 1] or seg == len(lengths) - 1:
                portion = (target - cumulative[seg]) / max(length, 0.000001)
                coord = interpolate(coords[seg], coords[seg + 1], min(1, max(0, portion)))
                break
        ratio = min(1, target / max(total, 0.001))
        arrival = departure + timedelta(seconds=route["durationSeconds"] * ratio)
        span = min(spacing, total) if idx == 0 else target - targets[idx - 1]
        points.append({"id": f"{route['id']}-{idx}", "mile": round(target, 1), "spanMiles": round(span, 3), "coordinates": coord, "segmentCoordinates": slice_route(coords, cumulative, previous, target), "lat": coord[1], "lon": coord[0], "arrivalTime": arrival.isoformat().replace("+00:00", "Z"), "risk": None, "weather": None})
        previous = target
    return points


def hourly_risk(wind, rain, snow, load):
    return classify_weather(float(wind or 0), float(rain or 0), float(snow or 0), load)


def weather_batch(points, departure):
    # Open-Meteo accepts comma-separated coordinate lists; batch requests keep sampling efficient.
    results = {}
    unique = {}
    for point in points:
        key = (round(point["lat"], 4), round(point["lon"], 4))
        unique.setdefault(key, []).append(point)
    entries = list(unique.items())
    cache_key_prefix = "weather-v1-"
    missing = []
    for key, refs in entries:
        cached = cache.get(cache_key_prefix + f"{key[0]}:{key[1]}:{departure.date()}")
        if cached:
            results[key] = cached
        else:
            missing.append((key, refs))
    for start in range(0, len(missing), 20):
        batch = missing[start:start + 20]
        coords = [item[0] for item in batch]
        params = {
            "latitude": ",".join(str(c[0]) for c in coords),
            "longitude": ",".join(str(c[1]) for c in coords),
            "hourly": "wind_speed_10m,rain,snowfall",
            "wind_speed_unit": "mph", "precipitation_unit": "inch", "timezone": "UTC",
            "forecast_days": 16, "past_days": 1, "timeformat": "unixtime",
        }
        response = api_get(settings.OPEN_METEO_BASE_URL, params)
        payloads = response if isinstance(response, list) else [response]
        if len(payloads) != len(batch):
            raise ValueError("Weather provider returned an unexpected number of checkpoint forecasts.")
        for ((key, _refs), payload) in zip(batch, payloads):
            hourly = payload.get("hourly") or {}
            times = hourly.get("time") or []
            records = []
            for i, stamp in enumerate(times):
                records.append({"time": int(stamp), "wind": float((hourly.get("wind_speed_10m") or [0])[i] or 0), "rain": float((hourly.get("rain") or [0])[i] or 0), "snow": float((hourly.get("snowfall") or [0])[i] or 0) / 2.54})
            results[key] = records
            cache.set(cache_key_prefix + f"{key[0]}:{key[1]}:{departure.date()}", records, settings.WEATHER_CACHE_SECONDS)
    return results


def nearest_weather(records, timestamp):
    if not records:
        raise ValueError("No forecast is available for a checkpoint.")
    return min(records, key=lambda item: abs(item["time"] - timestamp))


def demo_weather(lat, lon, timestamp):
    # Deterministic demonstration forecast; never presented as live data.
    seed = abs(math.sin(lat * 1.7 + lon * 0.31 + timestamp / 7200))
    wind = 9 + seed * 48
    rain = max(0, (seed - 0.56) * 0.32)
    snow = max(0, (seed - 0.89) * 2.6)
    return {"time": timestamp, "wind": wind, "rain": rain, "snow": snow}


def attach_weather(routes, departure, load_lb, demo):
    all_points = [point for route in routes for point in route["checkpoints"]]
    forecasts = {} if demo else weather_batch(all_points, departure)
    for route in routes:
        for point in route["checkpoints"]:
            key = (round(point["lat"], 4), round(point["lon"], 4))
            forecast_records = forecasts.get(key, [])
            eta_stamp = int(datetime.fromisoformat(point["arrivalTime"].replace("Z", "+00:00")).timestamp())
            weather = (demo_weather(point["lat"], point["lon"], eta_stamp) if demo else nearest_weather(forecast_records, eta_stamp))
            point["weather"] = {"windMph": round(weather["wind"], 1), "rainInHr": round(weather["rain"], 3), "snowInHr": round(weather["snow"], 2), "forecastTime": datetime.fromtimestamp(weather["time"], timezone.utc).isoformat().replace("+00:00", "Z")}
            point["risk"] = hourly_risk(weather["wind"], weather["rain"], weather["snow"], load_lb)
            # The map slider shows the forecast at the selected hour after departure.
            slider = []
            start_stamp = int(departure.timestamp())
            for offset in range(49):
                stamp = start_stamp + offset * 3600
                frame_weather = demo_weather(point["lat"], point["lon"], stamp) if demo else nearest_weather(forecast_records, stamp)
                risk = hourly_risk(frame_weather["wind"], frame_weather["rain"], frame_weather["snow"], load_lb)
                slider.append({"hour": offset, "level": risk["level"], "score": risk["score"], "windMph": round(frame_weather["wind"], 1), "rainInHr": round(frame_weather["rain"], 3), "snowInHr": round(frame_weather["snow"], 2)})
            point["forecastSeries"] = slider


def serialize_route(route, index):
    return {
        "id": route["id"], "name": route["name"], "coordinates": route["coordinates"],
        "distanceMiles": round(route["distanceMiles"], 1), "durationSeconds": round(route["durationSeconds"]),
        "durationHours": round(route["durationSeconds"] / 3600, 1), "demo": route.get("demo", False),
        "etaEstimateMethod": "Distance-proportional estimate from the routing provider's total duration.",
        "checkpoints": route["checkpoints"], "summary": route["summary"], "rank": index + 1,
        "recommended": route["recommended"], "recommendationReason": route.get("recommendationReason", ""),
    }


@require_GET
def health(_request):
    return JsonResponse({"status": "ok", "mode": "live" if settings.ORS_API_KEY else "demo", "routingConfigured": bool(settings.ORS_API_KEY)})


@require_GET
def geocode(request):
    query = request.GET.get("q", "").strip()
    if len(query) < 2:
        return fail("Enter at least two characters.")
    try:
        return JsonResponse(geocode_location(query))
    except ValueError as exc:
        return fail(str(exc), 404)
    except requests.RequestException:
        return fail("Location search is temporarily unavailable. Try again in a moment.", 502)


@require_POST
def analyze_trip(request):
    try:
        body = json.loads(request.body or "{}")
        origin_text = str(body.get("origin", "")).strip()
        destination_text = str(body.get("destination", "")).strip()
        load_lb = float(body.get("loadLb", 0))
        spacing = int(body.get("spacingMiles", 25))
        departure = utc_datetime(str(body.get("departure", "")))
        if len(origin_text) < 2 or len(destination_text) < 2:
            return fail("Enter both an origin and destination.")
        if load_lb <= 0 or load_lb > 100000:
            return fail("Load weight must be between 1 and 100,000 lb.")
        if spacing not in (10, 25, 50):
            return fail("Checkpoint spacing must be 10, 25, or 50 miles.")
        now = datetime.now(timezone.utc)
        if departure < now - timedelta(minutes=5) or departure > now + timedelta(days=14):
            return fail("Choose a departure from now through the next 14 days so the full 48-hour slider fits within the forecast window.")
        origin = geocode_location(origin_text)
        destination = geocode_location(destination_text)
        use_demo = settings.DEMO_MODE and not settings.ORS_API_KEY
        routes = demo_routes(origin, destination) if use_demo else live_routes(origin, destination)
        if len(routes) < 3:
            return fail("Three route alternatives could not be generated. Please adjust the endpoints.", 422)
        for route in routes:
            route["checkpoints"] = sample_points(route, spacing, departure, load_lb)
        attach_weather(routes, departure, load_lb, use_demo)
        for route in routes:
            route["summary"] = summarize_route(route["checkpoints"])
        ranked, winner = recommend(routes)
        return JsonResponse({
            "origin": origin, "destination": destination, "departure": departure.isoformat().replace("+00:00", "Z"),
            "loadLb": load_lb, "spacingMiles": spacing, "demo": use_demo,
            "weatherSource": "Simulated demo forecast" if use_demo else "Open-Meteo forecast",
            "routingSource": "Synthetic demo alternatives" if use_demo else "OpenRouteService driving-hgv",
            "recommendation": winner["id"] if winner else None,
            "recommendationMessage": "No route is free from No Travel conditions. Do not travel until a safe route or updated forecast is available." if not winner else "Recommended using the assessment's safety-first route ranking.",
            "routes": [serialize_route(route, index) for index, route in enumerate(ranked)],
            "assumptions": [
                "The checkpoint risk is the most severe of wind, rain, and snow after load rules are applied.",
                "Rain/snow shared band endpoints are assigned to the lower category. Average-risk scoring is Low=0, Moderate=1, High=2, Severe=3, No Travel=4, weighted by represented miles.",
                "Checkpoint ETAs are estimated in proportion to route distance because the routing response provides a total trip duration.",
                "No Travel miles are treated as a safety gate; among routes without them, the assessment ranking is applied: Severe miles, High miles, average risk, then travel time.",
                "The heatmap slider is hours after the selected departure time. Snowfall from Open-Meteo is converted from cm/hour to inches/hour.",
            ],
        })
    except (ValueError, TypeError, KeyError, json.JSONDecodeError) as exc:
        return fail(str(exc) or "Please check the trip inputs.")
    except requests.RequestException as exc:
        if settings.DEMO_MODE:
            return fail("A weather or geocoding provider could not be reached. Try again, or use a hosted deployment with provider access.", 502)
        return fail("A routing or weather provider could not be reached. Check the provider status and try again.", 502)
