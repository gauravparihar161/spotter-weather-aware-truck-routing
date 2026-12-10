"""Pure assessment rules. Weather rates are normalized to mph / inches per hour."""

LEVELS = ["Low", "Moderate", "High", "Severe", "No Travel"]
SCORE = {"Low": 0, "Moderate": 1, "High": 2, "Severe": 3, "No Travel": 4}


def classify_weather(wind_mph, rain_in_hr, snow_in_hr, load_lb):
    wind = "Low" if wind_mph < 25 else "Moderate" if wind_mph < 35 else "High" if wind_mph < 45 else "Severe" if wind_mph < 55 else "No Travel"
    rain = "Low" if rain_in_hr < 0.10 else "Moderate" if rain_in_hr <= 0.25 else "High" if rain_in_hr <= 0.50 else "Severe" if rain_in_hr <= 1.00 else "No Travel"
    snow = "Low" if snow_in_hr < 0.5 else "Moderate" if snow_in_hr <= 1.0 else "High" if snow_in_hr <= 2.0 else "Severe" if snow_in_hr <= 3.0 else "No Travel"
    reasons = []
    if wind_mph >= 55:
        wind = "No Travel"
        reasons.append("Wind is at least 55 mph")
    elif wind_mph >= 45 and load_lb > 30000:
        wind = "No Travel"
        reasons.append("45–54 mph wind with load above 30,000 lb")
    elif wind_mph >= 35 and load_lb > 40000:
        wind = "Severe"
        reasons.append("35–44 mph wind with load above 40,000 lb")
    components = {"wind": wind, "rain": rain, "snow": snow}
    overall = max(components.values(), key=lambda level: SCORE[level])
    causes = [name for name, level in components.items() if level == overall]
    return {"level": overall, "score": SCORE[overall], "components": components, "causes": causes, "loadRules": reasons}


def summarize_route(checkpoints):
    miles = {level: 0.0 for level in LEVELS}
    weighted_score = 0.0
    total = 0.0
    for point in checkpoints:
        span = float(point.get("spanMiles", 0))
        level = point["risk"]["level"]
        miles[level] += span
        weighted_score += point["risk"]["score"] * span
        total += span
    avg = weighted_score / total if total else 0.0
    return {
        "riskMiles": {key: round(value, 1) for key, value in miles.items()},
        "averageRisk": round(avg, 2),
        "safeToTravel": miles["No Travel"] == 0,
    }


def recommend(routes):
    # No-Travel mileage is a safety gate ahead of the assessment's stated tie-breaks.
    # Then follow the brief in order: Severe, High, average risk, trip duration.
    ordered = sorted(routes, key=lambda route: (
        route["summary"]["riskMiles"]["No Travel"],
        route["summary"]["riskMiles"]["Severe"],
        route["summary"]["riskMiles"]["High"],
        route["summary"]["averageRisk"],
        route["durationSeconds"],
    ))
    viable = [route for route in ordered if route["summary"]["safeToTravel"]]
    winner = viable[0] if viable else None
    if winner:
        winner["recommended"] = True
        winner["recommendationReason"] = "Best safety-first result among routes without No Travel checkpoints."
    for route in ordered:
        route.setdefault("recommended", False)
    return ordered, winner

