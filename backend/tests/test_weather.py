"""Tests for Open-Meteo unit verification, forecast horizon limits, missing data, and errors."""

from datetime import datetime, timedelta, timezone
from unittest.mock import patch

import pytest

from routing.exceptions import UpstreamAPIError, ValidationError
from routing.services.weather import (
    _parse_single_location_payload,
    fetch_hourly_weather_batch,
    validate_departure_window,
)


def _sample_open_meteo_payload(
    *,
    snow_unit="cm",
    snow_vals=None,
    rain_unit="inch",
    rain_vals=None,
    wind_vals=None,
):
    return {
        "hourly_units": {
            "time": "iso8601",
            "wind_speed_10m": "mp/h",
            "wind_gusts_10m": "mp/h",
            "rain": rain_unit,
            "snowfall": snow_unit,
            "temperature_2m": "°F",
            "weather_code": "wmo code",
        },
        "hourly": {
            "time": ["2026-12-15T12:00", "2026-12-15T13:00", "2026-12-15T14:00"],
            "wind_speed_10m": wind_vals or [20.0, 30.0, 40.0],
            "wind_gusts_10m": [25.0, 35.0, 45.0],
            "rain": rain_vals or [0.0, 0.25, 0.50],
            "snowfall": snow_vals or [0.0, 2.54, 5.08],
            "temperature_2m": [32.0, 31.0, 30.0],
            "weather_code": [0, 61, 73],
        },
    }


def test_snowfall_cm_to_inch_conversion_verified():
    payload = _sample_open_meteo_payload(snow_unit="cm", snow_vals=[0.0, 2.54, 5.08])
    series = _parse_single_location_payload(payload)
    obs = series.sample_at(datetime(2026, 12, 15, 13, 0, tzinfo=timezone.utc))
    assert obs.status == "available"
    assert obs.snow_in_hr == pytest.approx(1.0, abs=1e-4)
    assert obs.rain_in_hr == pytest.approx(0.25, abs=1e-4)


def test_unexpected_unit_raises_upstream_error():
    payload = _sample_open_meteo_payload(snow_unit="yards")
    with pytest.raises(UpstreamAPIError):
        _parse_single_location_payload(payload)


def test_outside_forecast_horizon_never_clamps_last_hour():
    series = _parse_single_location_payload(_sample_open_meteo_payload())
    obs_after = series.sample_at(datetime(2026, 12, 15, 15, 0, tzinfo=timezone.utc))
    assert obs_after.status == "unavailable"
    assert obs_after.unavailable_reason == "outside_forecast_horizon"

    obs_before = series.sample_at(datetime(2026, 12, 15, 11, 0, tzinfo=timezone.utc))
    assert obs_before.status == "unavailable"
    assert obs_before.unavailable_reason == "outside_forecast_horizon"


def test_null_values_mark_observation_unavailable():
    payload = _sample_open_meteo_payload(wind_vals=[20.0, None, 40.0])
    series = _parse_single_location_payload(payload)
    obs_exact = series.sample_at(datetime(2026, 12, 15, 13, 0, tzinfo=timezone.utc))
    assert obs_exact.status == "unavailable"
    assert obs_exact.unavailable_reason == "incomplete_forecast_data"

    # Interpolation between 12:00 (valid) and 13:00 (null) must also be unavailable
    obs_interp = series.sample_at(datetime(2026, 12, 15, 12, 30, tzinfo=timezone.utc))
    assert obs_interp.status == "unavailable"


def test_incomplete_array_length_raises_error():
    payload = _sample_open_meteo_payload()
    payload["hourly"]["rain"] = [0.0, 0.1]
    with pytest.raises(UpstreamAPIError):
        _parse_single_location_payload(payload)


def test_departure_horizon_validation():
    now = datetime(2026, 12, 15, 12, 0, tzinfo=timezone.utc)
    assert validate_departure_window(now + timedelta(hours=2), now_utc=now) == 0
    assert validate_departure_window(now - timedelta(hours=3), now_utc=now) == 2

    with pytest.raises(ValidationError):
        validate_departure_window(now - timedelta(days=3), now_utc=now)
    with pytest.raises(ValidationError):
        validate_departure_window(now + timedelta(days=20), now_utc=now)


def test_weather_api_timeout_handled():
    with patch(
        "routing.services.weather.request_json",
        side_effect=UpstreamAPIError("Open-Meteo timed out", status_code=504, code="upstream_timeout"),
    ):
        with pytest.raises(UpstreamAPIError) as exc_info:
            fetch_hourly_weather_batch([(40.0, -105.0)])
        assert exc_info.value.status_code == 504


def test_open_meteo_429_falls_back_to_met_no():
    met_payload = {
        "properties": {
            "meta": {
                "units": {
                    "wind_speed": "m/s",
                    "precipitation_amount": "mm",
                    "air_temperature": "celsius",
                }
            },
            "timeseries": [
                {
                    "time": "2026-12-15T12:00:00Z",
                    "data": {
                        "instant": {"details": {"wind_speed": 10.0, "air_temperature": 0.0}},
                        "next_1_hours": {
                            "summary": {"symbol_code": "lightsnow"},
                            "details": {"precipitation_amount": 2.54},
                        },
                    },
                }
            ],
        }
    }

    def fake_request(method, url, **kwargs):
        if "open-meteo" in url:
            raise UpstreamAPIError("rate limited", status_code=429, code="upstream_rate_limited")
        return 200, met_payload

    with patch("routing.services.weather.request_json", side_effect=fake_request):
        series_list = fetch_hourly_weather_batch([(40.0, -105.0)])

    assert len(series_list) == 1
    assert series_list[0].provider == "met_no"
    obs = series_list[0].sample_at(datetime(2026, 12, 15, 12, 0, tzinfo=timezone.utc))
    assert obs.status == "available"
    assert obs.wind_mph == pytest.approx(22.369, abs=0.05)
    assert obs.snow_in_hr == pytest.approx(1.0, abs=0.05)
