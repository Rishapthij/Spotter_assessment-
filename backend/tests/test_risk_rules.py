"""Exact threshold and load-weight rule tests for wind, rain, snow, and combined risk."""

from datetime import datetime, timezone

import pytest

from routing.engine.risk import classify_rain, classify_snow, classify_wind, evaluate_checkpoint
from routing.services.checkpoints import Checkpoint
from routing.services.weather import WeatherObservation


@pytest.mark.parametrize(
    ("wind_mph", "load_lb", "expected_risk", "expect_rule"),
    [
        # 25 mph threshold
        (24.9, 20_000, "Low", False),
        (25.0, 20_000, "Moderate", False),
        (25.1, 20_000, "Moderate", False),
        (34.9, 50_000, "Moderate", False),
        # 35 mph threshold + >40,000 lb rule
        (35.0, 40_000, "High", False),
        (35.0, 40_001, "Severe", True),
        (35.1, 40_001, "Severe", True),
        (44.9, 40_000, "High", False),
        (44.9, 40_001, "Severe", True),
        # 45 mph threshold + >30,000 lb rule
        (45.0, 30_000, "Severe", False),
        (45.0, 30_001, "No Travel", True),
        (45.1, 30_001, "No Travel", True),
        (54.9, 30_000, "Severe", False),
        (54.9, 30_001, "No Travel", True),
        # 55 mph threshold for any load
        (55.0, 1_000, "No Travel", True),
        (55.0, 80_000, "No Travel", True),
        (55.1, 10_000, "No Travel", True),
    ],
)
def test_wind_and_load_thresholds(wind_mph, load_lb, expected_risk, expect_rule):
    risk, rule = classify_wind(wind_mph, load_lb)
    assert risk == expected_risk
    assert (rule is not None) is expect_rule


@pytest.mark.parametrize(
    ("rain_in", "expected_risk"),
    [
        (0.00, "Low"),
        (0.09, "Low"),
        (0.10, "Moderate"),
        (0.24, "Moderate"),
        (0.25, "High"),
        (0.49, "High"),
        (0.50, "Severe"),
        (0.99, "Severe"),
        (1.00, "Severe"),
        (1.01, "No Travel"),
        (1.50, "No Travel"),
    ],
)
def test_rain_thresholds(rain_in, expected_risk):
    assert classify_rain(rain_in) == expected_risk


@pytest.mark.parametrize(
    ("snow_in", "expected_risk"),
    [
        (0.00, "Low"),
        (0.49, "Low"),
        (0.50, "Moderate"),
        (0.99, "Moderate"),
        (1.00, "High"),
        (1.99, "High"),
        (2.00, "Severe"),
        (2.99, "Severe"),
        (3.00, "Severe"),
        (3.01, "No Travel"),
        (4.00, "No Travel"),
    ],
)
def test_snow_thresholds(snow_in, expected_risk):
    assert classify_snow(snow_in) == expected_risk


def _dummy_cp() -> Checkpoint:
    now = datetime(2026, 12, 15, 12, 0, tzinfo=timezone.utc)
    return Checkpoint(
        index=0,
        lat=40.0,
        lon=-105.0,
        milepost=0.0,
        segment_miles=25.0,
        cumulative_seconds=0.0,
        eta_utc=now,
        eta_iso=now.isoformat(),
        is_origin=True,
        is_destination=False,
    )


def test_combined_worst_case_precedence():
    cp = _dummy_cp()
    # Low wind, High rain, Severe snow -> Severe
    obs = WeatherObservation(status="available", wind_mph=10.0, rain_in_hr=0.30, snow_in_hr=2.2)
    ec = evaluate_checkpoint(cp, obs, load_weight_lb=20_000)
    assert ec.risk_level == "Severe"
    assert ec.dominant_factor == "snow"


def test_unavailable_weather_never_classified_as_low():
    cp = _dummy_cp()
    obs = WeatherObservation(status="unavailable", unavailable_reason="outside_forecast_horizon")
    ec = evaluate_checkpoint(cp, obs, load_weight_lb=20_000)
    assert ec.risk_level == "Unavailable"
    assert ec.risk_score is None
