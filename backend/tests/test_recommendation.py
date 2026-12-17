"""Tests for route recommendation order, tie-breakers, No Travel gating, endpoint hazards, and coverage."""

from datetime import datetime, timedelta, timezone

import pytest

from routing.engine.recommendation import recommend_routes
from routing.engine.risk import RISK_SCORE, evaluate_checkpoint, summarize_route_risk
from routing.services.checkpoints import Checkpoint
from routing.services.routing import RouteOption, RouteVertex
from routing.services.weather import WeatherObservation


def _make_route_with_segments(
    route_id: str,
    name: str,
    segment_risks: list[tuple[float, str]],
    *,
    total_seconds: float = 3600.0,
    destination_risk: str = "Low",
    load_weight_lb: float = 20_000.0,
):
    """Helper building a synthetic route with exact per-segment risk classifications."""
    total_miles = sum(m for m, _ in segment_risks)
    t0 = datetime(2026, 12, 15, 12, 0, tzinfo=timezone.utc)
    verts = [
        RouteVertex(lat=40.0, lon=-100.0, cumulative_miles=0.0, cumulative_seconds=0.0),
        RouteVertex(
            lat=41.0,
            lon=-100.0,
            cumulative_miles=total_miles,
            cumulative_seconds=total_seconds,
        ),
    ]
    route = RouteOption(
        route_id=route_id,
        name=name,
        total_miles=total_miles,
        total_seconds=total_seconds,
        vertices=verts,
    )

    obs_map = {
        "Low": WeatherObservation(status="available", wind_mph=10.0, rain_in_hr=0.0, snow_in_hr=0.0),
        "Moderate": WeatherObservation(status="available", wind_mph=28.0, rain_in_hr=0.0, snow_in_hr=0.0),
        "High": WeatherObservation(status="available", wind_mph=38.0, rain_in_hr=0.0, snow_in_hr=0.0),
        "Severe": WeatherObservation(status="available", wind_mph=48.0, rain_in_hr=0.0, snow_in_hr=0.0),
        "No Travel": WeatherObservation(status="available", wind_mph=60.0, rain_in_hr=0.0, snow_in_hr=0.0),
        "Unavailable": WeatherObservation(status="unavailable", unavailable_reason="outside_forecast_horizon"),
    }

    evaluated = []
    mile = 0.0
    for i, (seg_miles, risk_lvl) in enumerate(segment_risks):
        frac = mile / total_miles if total_miles > 0 else 0.0
        secs = total_seconds * frac
        eta = t0 + timedelta(seconds=secs)
        cp = Checkpoint(
            index=i,
            lat=40.0 + frac,
            lon=-100.0,
            milepost=mile,
            segment_miles=seg_miles,
            cumulative_seconds=secs,
            eta_utc=eta,
            eta_iso=eta.isoformat(),
            is_origin=(i == 0),
            is_destination=False,
        )
        evaluated.append(evaluate_checkpoint(cp, obs_map[risk_lvl], load_weight_lb))
        mile += seg_miles

    dest_eta = t0 + timedelta(seconds=total_seconds)
    dest_cp = Checkpoint(
        index=len(segment_risks),
        lat=41.0,
        lon=-100.0,
        milepost=total_miles,
        segment_miles=0.0,
        cumulative_seconds=total_seconds,
        eta_utc=dest_eta,
        eta_iso=dest_eta.isoformat(),
        is_origin=False,
        is_destination=True,
    )
    evaluated.append(evaluate_checkpoint(dest_cp, obs_map[destination_risk], load_weight_lb))
    return summarize_route_risk(route, evaluated, min_coverage_pct=80.0)


def test_assessment_ranking_priority_order():
    # Priority 1: Fewest Severe miles beats fewer High miles / faster travel time
    r1 = _make_route_with_segments("r1", "Route A", [(25, "Severe"), (75, "Low")], total_seconds=3600)
    r2 = _make_route_with_segments("r2", "Route B", [(75, "High"), (25, "Low")], total_seconds=7200)
    ordered, rec = recommend_routes([r1, r2])
    assert rec["has_verified_safe_route"] is True
    assert rec["recommended_route_id"] == "r2"
    assert ordered[0].route_id == "r2"


def test_tie_breaker_high_miles_then_avg_risk_then_time():
    # Tie on Severe (0 mi): fewest High miles wins
    a = _make_route_with_segments("a", "A", [(25, "High"), (75, "Low")], total_seconds=3000)
    b = _make_route_with_segments("b", "B", [(10, "High"), (90, "Moderate")], total_seconds=5000)
    _, rec = recommend_routes([a, b])
    assert rec["recommended_route_id"] == "b"

    # Tie on Severe (0) & High (25): lowest distance-weighted avg risk wins
    c = _make_route_with_segments("c", "C", [(25, "High"), (50, "Moderate"), (25, "Low")], total_seconds=3000)
    d = _make_route_with_segments("d", "D", [(25, "High"), (75, "Low")], total_seconds=4500)
    _, rec2 = recommend_routes([c, d])
    assert rec2["recommended_route_id"] == "d"

    # Tie on Severe, High, Avg Risk: shortest travel time wins
    e = _make_route_with_segments("e", "E", [(25, "High"), (75, "Low")], total_seconds=4000)
    f = _make_route_with_segments("f", "F", [(25, "High"), (75, "Low")], total_seconds=3500)
    _, rec3 = recommend_routes([e, f])
    assert rec3["recommended_route_id"] == "f"


def test_distance_weighted_average_risk_accuracy():
    r = _make_route_with_segments("r", "R", [(25, "High"), (75, "Low")])
    expected = (25 * RISK_SCORE["High"] + 75 * RISK_SCORE["Low"]) / 100.0
    assert r.average_risk == pytest.approx(expected, abs=1e-4)
    assert r.severe_miles + r.high_miles + r.moderate_miles + r.low_miles + r.no_travel_miles + r.unavailable_miles == 100.0


def test_no_travel_ineligible_even_with_fewer_severe_miles():
    # r_bad has 0 Severe miles but 10 No Travel miles -> ineligible!
    r_bad = _make_route_with_segments("bad", "Bad", [(10, "No Travel"), (90, "Low")], total_seconds=3000)
    r_ok = _make_route_with_segments("ok", "OK", [(30, "Severe"), (70, "Low")], total_seconds=4000)
    ordered, rec = recommend_routes([r_bad, r_ok])
    assert rec["has_verified_safe_route"] is True
    assert rec["recommended_route_id"] == "ok"
    assert ordered[0].route_id == "ok"
    assert ordered[1].is_eligible is False


def test_all_routes_no_travel_shows_warning_and_no_recommendation():
    r1 = _make_route_with_segments("r1", "R1", [(25, "No Travel"), (75, "Low")])
    r2 = _make_route_with_segments("r2", "R2", [(50, "No Travel"), (50, "Low")])
    _, rec = recommend_routes([r1, r2])
    assert rec["has_verified_safe_route"] is False
    assert rec["recommended_route_id"] is None
    assert rec["eligibility_status"] == "no_safe_route"
    assert "NO SAFE ROUTE AVAILABLE" in rec["warning"]


def test_destination_no_travel_endpoint_hazard_disqualifies_without_adding_miles():
    r_dest_bad = _make_route_with_segments(
        "dest_bad",
        "Dest Bad",
        [(100, "Low")],
        destination_risk="No Travel",
    )
    assert r_dest_bad.no_travel_miles == 0.0
    assert r_dest_bad.low_miles == 100.0
    assert r_dest_bad.destination_no_travel is True
    assert r_dest_bad.is_no_travel_free is False
    assert r_dest_bad.is_eligible is False

    r_ok = _make_route_with_segments("ok", "OK", [(50, "High"), (50, "Low")], destination_risk="Low")
    _, rec = recommend_routes([r_dest_bad, r_ok])
    assert rec["recommended_route_id"] == "ok"


def test_weather_coverage_policy_and_partial_coverage_caveat():
    # 75% coverage (< 80% min policy) -> ineligible
    low_cov = _make_route_with_segments("low_cov", "LowCov", [(75, "Low"), (25, "Unavailable")])
    assert low_cov.weather_coverage_pct == 75.0
    assert low_cov.has_sufficient_coverage is False
    assert low_cov.is_eligible is False

    _, rec_insufficient = recommend_routes([low_cov], min_coverage_pct=80.0)
    assert rec_insufficient["has_verified_safe_route"] is False
    assert rec_insufficient["recommended_route_id"] is None
    assert rec_insufficient["eligibility_status"] == "insufficient_weather_coverage"
    assert "INSUFFICIENT WEATHER COVERAGE" in rec_insufficient["warning"]

    # 85% coverage (>= 80% but < 100%) -> eligible with partial coverage caveat, never fully verified safe
    partial = _make_route_with_segments("partial", "Partial", [(85, "Low"), (15, "Unavailable")])
    assert partial.weather_coverage_pct == 85.0
    assert partial.is_eligible is True
    assert partial.is_fully_verified_weather is False

    _, rec_partial = recommend_routes([partial], min_coverage_pct=80.0)
    assert rec_partial["has_verified_safe_route"] is True
    assert rec_partial["is_fully_verified_safe"] is False
    assert rec_partial["eligibility_status"] == "partial_coverage_recommended"
    assert "Partial weather coverage" in rec_partial["warning"]


def test_dynamic_recommendation_explanation_bullets_reflect_metrics():
    fastest_hazard = _make_route_with_segments(
        "r_fast",
        "Route A (Fastest)",
        [(25, "Severe"), (35, "High"), (40, "Low")],
        total_seconds=3600,
    )
    safer_longer = _make_route_with_segments(
        "r_safe",
        "Route B (Alt)",
        [(100, "Low")],
        total_seconds=3600 + 18 * 60,
        destination_risk="Low",
    )
    _, rec = recommend_routes([fastest_hazard, safer_longer])
    assert rec["recommended_route_id"] == "r_safe"
    bullets_text = " ".join(rec["explanation_bullets"])
    assert "Avoids severe-weather exposure" in bullets_text
    assert "35.0 fewer miles exposed to high wind" in bullets_text
    assert "18 minutes longer than the shortest route" in bullets_text
    assert "Destination weather verified (Low risk at arrival)." in bullets_text
