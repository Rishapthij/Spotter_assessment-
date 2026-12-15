"""Pure-Python weather risk classification, load-weight rules, and segment distance aggregation."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from django.conf import settings

from routing.services.checkpoints import Checkpoint
from routing.services.routing import RouteOption
from routing.services.weather import WeatherObservation

RISK_LEVELS = ("Low", "Moderate", "High", "Severe", "No Travel")
RISK_SCORE: dict[str, int] = {
    "Low": 1,
    "Moderate": 2,
    "High": 3,
    "Severe": 4,
    "No Travel": 5,
}
RISK_INTENSITY: dict[str, float] = {
    "Low": 0.15,
    "Moderate": 0.42,
    "High": 0.68,
    "Severe": 0.90,
    "No Travel": 1.00,
}


def classify_wind(wind_mph: float, load_weight_lb: float) -> tuple[str, str | None]:
    """Classify wind speed (mph) with assessment load-weight escalation rules."""
    w = max(0.0, float(wind_mph))
    if w >= 55.0:
        return "No Travel", "Wind >= 55 mph (No Travel for any load)"
    if w >= 45.0:
        if load_weight_lb > 30_000.0:
            return "No Travel", "Wind 45–54 mph with load > 30,000 lb -> No Travel"
        return "Severe", None
    if w >= 35.0:
        if load_weight_lb > 40_000.0:
            return "Severe", "Wind 35–44 mph with load > 40,000 lb -> Severe"
        return "High", None
    if w >= 25.0:
        return "Moderate", None
    return "Low", None


def classify_rain(rain_in_hr: float) -> str:
    """Classify rainfall rate (in/hr) per assessment thresholds."""
    r = max(0.0, float(rain_in_hr))
    if r > 1.00:
        return "No Travel"
    if r >= 0.50:
        return "Severe"
    if r >= 0.25:
        return "High"
    if r >= 0.10:
        return "Moderate"
    return "Low"


def classify_snow(snow_in_hr: float) -> str:
    """Classify snowfall rate (in/hr) per assessment thresholds."""
    s = max(0.0, float(snow_in_hr))
    if s > 3.00:
        return "No Travel"
    if s >= 2.00:
        return "Severe"
    if s >= 1.00:
        return "High"
    if s >= 0.50:
        return "Moderate"
    return "Low"


@dataclass(frozen=True)
class EvaluatedCheckpoint:
    checkpoint: Checkpoint
    weather: WeatherObservation
    risk_level: str  # "Low" | "Moderate" | "High" | "Severe" | "No Travel" | "Unavailable"
    risk_score: int | None
    wind_risk: str | None
    rain_risk: str | None
    snow_risk: str | None
    dominant_factor: str | None
    load_rule_applied: str | None

    def to_dict(self) -> dict[str, Any]:
        cp = self.checkpoint
        wx = self.weather
        return {
            "index": cp.index,
            "lat": round(cp.lat, 6),
            "lon": round(cp.lon, 6),
            "milepost": cp.milepost,
            "segment_miles": cp.segment_miles,
            "cumulative_seconds": cp.cumulative_seconds,
            "eta_utc": cp.eta_iso,
            "is_origin": cp.is_origin,
            "is_destination": cp.is_destination,
            "weather_status": wx.status,
            "unavailable_reason": wx.unavailable_reason,
            "risk_level": self.risk_level,
            "risk_score": self.risk_score,
            "dominant_factor": self.dominant_factor,
            "load_rule_applied": self.load_rule_applied,
            "weather": {
                "wind_mph": wx.wind_mph,
                "wind_gusts_mph": wx.wind_gusts_mph,
                "rain_in_hr": wx.rain_in_hr,
                "snow_in_hr": wx.snow_in_hr,
                "temperature_f": wx.temperature_f,
                "weather_code": wx.weather_code,
                "wind_risk": self.wind_risk,
                "rain_risk": self.rain_risk,
                "snow_risk": self.snow_risk,
            },
        }


@dataclass(frozen=True)
class RouteRiskSummary:
    route_id: str
    name: str
    total_miles: float
    total_seconds: float
    is_truck_aware: bool
    low_miles: float
    moderate_miles: float
    high_miles: float
    severe_miles: float
    no_travel_miles: float
    unavailable_miles: float
    covered_miles: float
    weather_coverage_pct: float
    average_risk: float | None
    max_risk: str
    origin_risk: str
    destination_risk: str
    destination_no_travel: bool
    destination_unavailable: bool
    is_no_travel_free: bool
    has_sufficient_coverage: bool
    is_fully_verified_weather: bool
    is_eligible: bool
    eligibility_reasons: list[str]
    checkpoints: list[EvaluatedCheckpoint]
    geometry: list[list[float]]  # [[lon, lat], ...] for GeoJSON


def evaluate_checkpoint(
    cp: Checkpoint,
    obs: WeatherObservation,
    load_weight_lb: float,
) -> EvaluatedCheckpoint:
    """Evaluate weather and load-weight risk for a single checkpoint."""
    if obs.status != "available" or obs.wind_mph is None or obs.rain_in_hr is None or obs.snow_in_hr is None:
        return EvaluatedCheckpoint(
            checkpoint=cp,
            weather=obs,
            risk_level="Unavailable",
            risk_score=None,
            wind_risk=None,
            rain_risk=None,
            snow_risk=None,
            dominant_factor=None,
            load_rule_applied=None,
        )

    wind_risk, load_rule = classify_wind(obs.wind_mph, load_weight_lb)
    rain_risk = classify_rain(obs.rain_in_hr)
    snow_risk = classify_snow(obs.snow_in_hr)

    factors = [
        ("wind", wind_risk),
        ("rain", rain_risk),
        ("snow", snow_risk),
    ]
    max_score = max(RISK_SCORE[level] for _, level in factors)
    top_factors = [name for name, level in factors if RISK_SCORE[level] == max_score]
    overall_level = next(level for _, level in factors if RISK_SCORE[level] == max_score)

    return EvaluatedCheckpoint(
        checkpoint=cp,
        weather=obs,
        risk_level=overall_level,
        risk_score=max_score,
        wind_risk=wind_risk,
        rain_risk=rain_risk,
        snow_risk=snow_risk,
        dominant_factor=", ".join(top_factors),
        load_rule_applied=load_rule if wind_risk == overall_level else None,
    )


def summarize_route_risk(
    route: RouteOption,
    evaluated_checkpoints: list[EvaluatedCheckpoint],
    *,
    min_coverage_pct: float | None = None,
) -> RouteRiskSummary:
    """Aggregate segment miles by risk level, endpoint hazards, and distance-weighted average risk."""
    threshold_pct = (
        float(settings.MIN_WEATHER_COVERAGE_PCT)
        if min_coverage_pct is None
        else float(min_coverage_pct)
    )

    totals: dict[str, float] = {
        "Low": 0.0,
        "Moderate": 0.0,
        "High": 0.0,
        "Severe": 0.0,
        "No Travel": 0.0,
        "Unavailable": 0.0,
    }
    weighted_risk_sum = 0.0
    covered_miles = 0.0

    for ec in evaluated_checkpoints:
        seg = ec.checkpoint.segment_miles
        if seg <= 0.0:
            continue
        totals[ec.risk_level] += seg
        if ec.risk_score is not None:
            weighted_risk_sum += ec.risk_score * seg
            covered_miles += seg

    total_miles = round(route.total_miles, 4)
    sum_all = sum(totals.values())
    if total_miles > 0.0 and abs(sum_all - total_miles) > 0.0:
        total_miles = round(sum_all, 4)

    coverage_pct = (
        round((covered_miles / total_miles) * 100.0, 2) if total_miles > 0.0 else 0.0
    )
    avg_risk = round(weighted_risk_sum / covered_miles, 4) if covered_miles > 0.0 else None

    available_scores = [
        (ec.risk_score, ec.risk_level)
        for ec in evaluated_checkpoints
        if ec.risk_score is not None
    ]
    max_risk = max(available_scores, key=lambda item: item[0])[1] if available_scores else "Unavailable"

    origin_cp = evaluated_checkpoints[0]
    dest_cp = evaluated_checkpoints[-1]
    dest_no_travel = dest_cp.risk_level == "No Travel"
    dest_unavailable = dest_cp.risk_level == "Unavailable"

    no_travel_miles = round(totals["No Travel"], 4)
    unavailable_miles = round(totals["Unavailable"], 4)

    is_no_travel_free = (no_travel_miles == 0.0) and (not dest_no_travel)
    has_sufficient_coverage = coverage_pct >= threshold_pct
    is_fully_verified = (unavailable_miles == 0.0) and (not dest_unavailable)
    is_eligible = is_no_travel_free and has_sufficient_coverage

    reasons: list[str] = []
    if no_travel_miles > 0.0:
        reasons.append(f"{no_travel_miles:.1f} mi classified as No Travel")
    if dest_no_travel:
        reasons.append("Destination endpoint has No Travel hazard (0.0 segment mi)")
    if not has_sufficient_coverage:
        reasons.append(
            f"Weather coverage {coverage_pct:.1f}% is below minimum {threshold_pct:.0f}% threshold"
        )

    return RouteRiskSummary(
        route_id=route.route_id,
        name=route.name,
        total_miles=round(total_miles, 2),
        total_seconds=round(route.total_seconds, 1),
        is_truck_aware=route.is_truck_aware,
        low_miles=round(totals["Low"], 2),
        moderate_miles=round(totals["Moderate"], 2),
        high_miles=round(totals["High"], 2),
        severe_miles=round(totals["Severe"], 2),
        no_travel_miles=round(no_travel_miles, 2),
        unavailable_miles=round(unavailable_miles, 2),
        covered_miles=round(covered_miles, 2),
        weather_coverage_pct=coverage_pct,
        average_risk=avg_risk,
        max_risk=max_risk,
        origin_risk=origin_cp.risk_level,
        destination_risk=dest_cp.risk_level,
        destination_no_travel=dest_no_travel,
        destination_unavailable=dest_unavailable,
        is_no_travel_free=is_no_travel_free,
        has_sufficient_coverage=has_sufficient_coverage,
        is_fully_verified_weather=is_fully_verified,
        is_eligible=is_eligible,
        eligibility_reasons=reasons,
        checkpoints=evaluated_checkpoints,
        geometry=[[round(v.lon, 6), round(v.lat, 6)] for v in route.vertices],
    )
