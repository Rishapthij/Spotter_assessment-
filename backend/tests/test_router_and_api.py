"""Tests for OSRM route decoding/deduplication/fallback, heatmap frames, and Django API validation."""

import json
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

import pytest
from django.core.cache import cache
from django.test import Client

from routing.exceptions import ValidationError
from routing.services.geocoding import LocationResult
from routing.services.routing import METERS_PER_MILE, fetch_routes


def _mock_osrm_route(coords_lat_lon, miles, seconds, street="I-80"):
    total_meters = miles * METERS_PER_MILE
    n_edges = len(coords_lat_lon) - 1
    edge_dist = [total_meters / n_edges] * n_edges
    edge_dur = [seconds / n_edges] * n_edges
    return {
        "distance": total_meters,
        "duration": seconds,
        "geometry": {
            "type": "LineString",
            "coordinates": [[lon, lat] for lat, lon in coords_lat_lon],
        },
        "legs": [
            {
                "summary": street,
                "annotation": {
                    "distance": edge_dist,
                    "duration": edge_dur,
                },
            }
        ],
    }


def test_osrm_deduplication_and_waypoint_fallback():
    cache.clear()
    origin = LocationResult(lat=41.88, lon=-87.63, display_name="Chicago, IL")
    dest = LocationResult(lat=41.59, lon=-93.62, display_name="Des Moines, IA")

    route_primary = _mock_osrm_route([(41.88, -87.63), (41.70, -90.50), (41.59, -93.62)], 330.0, 18000.0, "I-80")
    route_dup = _mock_osrm_route([(41.88, -87.63), (41.70, -90.50), (41.59, -93.62)], 330.0, 18000.0, "I-80")
    route_north = _mock_osrm_route([(41.88, -87.63), (42.80, -90.50), (41.59, -93.62)], 355.0, 19800.0, "US-20")
    route_south = _mock_osrm_route([(41.88, -87.63), (40.40, -90.50), (41.59, -93.62)], 365.0, 20400.0, "I-74")

    call_count = 0

    def fake_request(method, url, *, params=None, **kwargs):
        nonlocal call_count
        call_count += 1
        if call_count == 1:
            return 200, {"code": "Ok", "routes": [route_primary, route_dup]}
        if call_count == 2:
            return 200, {"code": "Ok", "routes": [route_north]}
        return 200, {"code": "Ok", "routes": [route_south]}

    with patch("routing.services.routing.request_json", side_effect=fake_request):
        res = fetch_routes(origin, dest)

    assert res.is_truck_aware is False
    assert len(res.routes) == 3
    assert res.routes[0].name.startswith("Route A")
    assert res.routes[1].name.startswith("Route B")
    assert res.routes[2].name.startswith("Route C")
    assert "OSRM driving geometry" in res.route_notice


def test_api_validation_errors():
    client = Client()
    valid_dep = (datetime.now(timezone.utc) + timedelta(hours=2)).isoformat()

    # Missing origin
    r1 = client.post(
        "/api/routes/analyze/",
        data=json.dumps(
            {"origin": "", "destination": "Denver, CO", "departure_time": valid_dep, "load_weight": 35000, "interval_miles": 25}
        ),
        content_type="application/json",
    )
    assert r1.status_code == 400

    # Negative load weight
    r2 = client.post(
        "/api/routes/analyze/",
        data=json.dumps(
            {"origin": "Chicago, IL", "destination": "Denver, CO", "departure_time": valid_dep, "load_weight": -100, "interval_miles": 25}
        ),
        content_type="application/json",
    )
    assert r2.status_code == 400

    # Unsupported interval
    r3 = client.post(
        "/api/routes/analyze/",
        data=json.dumps(
            {"origin": "Chicago, IL", "destination": "Denver, CO", "departure_time": valid_dep, "load_weight": 35000, "interval_miles": 15}
        ),
        content_type="application/json",
    )
    assert r3.status_code == 400

    # Invalid departure datetime format
    r4 = client.post(
        "/api/routes/analyze/",
        data=json.dumps(
            {"origin": "Chicago, IL", "destination": "Denver, CO", "departure_time": "not-a-date", "load_weight": 35000, "interval_miles": 25}
        ),
        content_type="application/json",
    )
    assert r4.status_code == 400

    # Naive departure datetime when origin timezone is unavailable
    with patch(
        "routing.views.geocode_location",
        side_effect=[
            LocationResult(lat=41.88, lon=-87.63, display_name="Chicago, IL", timezone_name=None),
            LocationResult(lat=39.74, lon=-104.99, display_name="Denver, CO", timezone_name=None),
        ],
    ):
        r5 = client.post(
            "/api/routes/analyze/",
            data=json.dumps(
                {"origin": "Chicago, IL", "destination": "Denver, CO", "departure_time": "2026-12-15T12:00:00", "load_weight": 35000, "interval_miles": 25}
            ),
            content_type="application/json",
        )
        assert r5.status_code == 400


def test_api_analyze_end_to_end_mocked():
    cache.clear()
    client = Client()
    now = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)
    dep = now + timedelta(hours=1)

    hours = [(now + timedelta(hours=h)).strftime("%Y-%m-%dT%H:%M") for h in range(72)]
    wx_payload_calm = {
        "hourly_units": {
            "time": "iso8601",
            "wind_speed_10m": "mp/h",
            "wind_gusts_10m": "mp/h",
            "rain": "inch",
            "snowfall": "cm",
            "temperature_2m": "°F",
            "weather_code": "wmo code",
        },
        "hourly": {
            "time": hours,
            "wind_speed_10m": [15.0] * 72,
            "wind_gusts_10m": [20.0] * 72,
            "rain": [0.0] * 72,
            "snowfall": [0.0] * 72,
            "temperature_2m": [45.0] * 72,
            "weather_code": [0] * 72,
        },
    }

    route_a = _mock_osrm_route([(41.88, -87.63), (41.70, -90.0), (41.59, -93.62)], 300.0, 18000.0, "I-80")
    route_b = _mock_osrm_route([(41.88, -87.63), (42.60, -90.5), (41.59, -93.62)], 320.0, 19500.0, "I-88")
    route_c = _mock_osrm_route([(41.88, -87.63), (40.50, -90.5), (41.59, -93.62)], 340.0, 21000.0, "I-74")

    def fake_geocode(val, field_name="location"):
        if "Chicago" in str(val):
            return LocationResult(lat=41.88, lon=-87.63, display_name="Chicago, IL")
        return LocationResult(lat=41.59, lon=-93.62, display_name="Des Moines, IA")

    osrm_calls = 0

    def fake_request_json(method, url, **kwargs):
        nonlocal osrm_calls
        if "/route/v1/" in url:
            osrm_calls += 1
            if osrm_calls == 1:
                return 200, {"code": "Ok", "routes": [route_a, route_b]}
            return 200, {"code": "Ok", "routes": [route_c]}
        if "open-meteo" in url:
            lats = str(kwargs["params"]["latitude"]).split(",")
            return 200, (wx_payload_calm if len(lats) == 1 else [wx_payload_calm] * len(lats))
        raise AssertionError(f"Unexpected URL: {url}")

    with (
        patch("routing.views.geocode_location", side_effect=fake_geocode),
        patch("routing.services.routing.request_json", side_effect=fake_request_json),
        patch("routing.services.weather.request_json", side_effect=fake_request_json),
    ):
        resp = client.post(
            "/api/routes/analyze/",
            data=json.dumps(
                {
                    "origin": "Chicago, IL",
                    "destination": "Des Moines, IA",
                    "departure_time": dep.isoformat(),
                    "load_weight": 35000,
                    "interval_miles": 50,
                }
            ),
            content_type="application/json",
        )

    assert resp.status_code == 200
    body = resp.json()
    assert body["is_truck_aware"] is False
    assert len(body["routes"]) == 3
    assert body["recommendation"]["has_verified_safe_route"] is True
    assert body["recommendation"]["recommended_route_id"] == body["routes"][0]["route_id"]
    assert len(body["heatmap"]["frames"]) == 49
    assert body["routes"][0]["weather_coverage_pct"] == 100.0
    assert body["routes"][0]["endpoint_hazards"]["destination_segment_miles"] == 0.0


def test_health_endpoint():
    client = Client()
    resp = client.get("/api/health/")
    assert resp.status_code == 200
    assert resp.json()["status"] == "ok"


def test_geocode_suggest_endpoint_returns_json():
    client = Client()
    mocked = [LocationResult(lat=41.88, lon=-87.63, display_name="Chicago, IL")]
    with patch("routing.views.autocomplete_location", return_value=mocked):
        resp = client.get("/api/geocode/?q=Chicago")
    assert resp.status_code == 200
    data = resp.json()
    assert len(data["results"]) == 1
    assert data["results"][0]["display_name"] == "Chicago, IL"


def test_osrm_no_route_error_handled_clearly():
    cache.clear()
    origin = LocationResult(lat=8.0883, lon=77.5385, display_name="Kanniyakumari, India")
    dest = LocationResult(lat=32.7266, lon=74.8570, display_name="Jammu, India")

    with patch(
        "routing.services.routing.request_json",
        return_value=(400, {"code": "NoRoute", "message": "Impossible route between points"}),
    ):
        with pytest.raises(ValidationError) as exc_info:
            fetch_routes(origin, dest)
        assert exc_info.value.code == "no_route_found"
        assert "Impossible route" in exc_info.value.message


def test_departure_window_advisor_detects_safer_shift_without_extra_calls():
    cache.clear()
    client = Client()
    now = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)
    dep = now + timedelta(hours=1)

    hours = [(now + timedelta(hours=h)).strftime("%Y-%m-%dT%H:%M") for h in range(72)]
    # Hours 0..4 have 48 mph gusts/winds (Severe for 25k lb); calm 12 mph afterward.
    winds = [48.0 if h < 5 else 12.0 for h in range(72)]
    wx_payload = {
        "hourly_units": {
            "time": "iso8601",
            "wind_speed_10m": "mp/h",
            "wind_gusts_10m": "mp/h",
            "rain": "inch",
            "snowfall": "cm",
            "temperature_2m": "°F",
            "weather_code": "wmo code",
        },
        "hourly": {
            "time": hours,
            "wind_speed_10m": winds,
            "wind_gusts_10m": winds,
            "rain": [0.0] * 72,
            "snowfall": [0.0] * 72,
            "temperature_2m": [45.0] * 72,
            "weather_code": [0] * 72,
        },
    }

    route_a = _mock_osrm_route([(41.88, -87.63), (41.70, -90.0), (41.59, -93.62)], 200.0, 10800.0, "I-80")

    def fake_geocode(val, field_name="location"):
        if "Chicago" in str(val):
            return LocationResult(lat=41.88, lon=-87.63, display_name="Chicago, IL")
        return LocationResult(lat=41.59, lon=-93.62, display_name="Des Moines, IA")

    osrm_calls = 0
    weather_calls = 0

    def fake_request_json(method, url, **kwargs):
        nonlocal osrm_calls, weather_calls
        if "/route/v1/" in url:
            osrm_calls += 1
            if osrm_calls == 1:
                return 200, {"code": "Ok", "routes": [route_a]}
            return 200, {"code": "Ok", "routes": []}
        if "open-meteo" in url:
            weather_calls += 1
            lats = str(kwargs["params"]["latitude"]).split(",")
            return 200, (wx_payload if len(lats) == 1 else [wx_payload] * len(lats))
        raise AssertionError(f"Unexpected URL: {url}")

    with (
        patch("routing.views.geocode_location", side_effect=fake_geocode),
        patch("routing.services.routing.request_json", side_effect=fake_request_json),
        patch("routing.services.weather.request_json", side_effect=fake_request_json),
    ):
        resp = client.post(
            "/api/routes/analyze/",
            data=json.dumps(
                {
                    "origin": "Chicago, IL",
                    "destination": "Des Moines, IA",
                    "departure_time": dep.isoformat(),
                    "load_weight": 25000,
                    "interval_miles": 50,
                }
            ),
            content_type="application/json",
        )

    assert resp.status_code == 200
    body = resp.json()
    advisor = body["departure_window_advisor"]
    assert advisor["has_better_window"] is True
    assert advisor["shift_hours"] == 4
    assert advisor["baseline_eligible"] is True
    assert advisor["suggested_eligible"] is True
    assert advisor["becomes_eligible"] is False
    assert advisor["baseline_severe_miles"] > 0
    assert advisor["suggested_severe_miles"] == 0.0
    assert advisor["hazard_reduction_miles"]["severe"] == advisor["baseline_severe_miles"]
    assert weather_calls <= 2


def test_departure_window_advisor_marks_becomes_eligible_and_covers_full_journey():
    cache.clear()
    client = Client()
    now = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)
    dep = now + timedelta(hours=1)

    hours = [(now + timedelta(hours=h)).strftime("%Y-%m-%dT%H:%M") for h in range(96)]
    # Hours 0..6 have 60 mph winds (No Travel); clears afterward across a 40h journey.
    winds = [60.0 if h < 7 else 10.0 for h in range(96)]
    wx_payload = {
        "hourly_units": {
            "time": "iso8601",
            "wind_speed_10m": "mp/h",
            "wind_gusts_10m": "mp/h",
            "rain": "inch",
            "snowfall": "cm",
            "temperature_2m": "°F",
            "weather_code": "wmo code",
        },
        "hourly": {
            "time": hours,
            "wind_speed_10m": winds,
            "wind_gusts_10m": winds,
            "rain": [0.0] * 96,
            "snowfall": [0.0] * 96,
            "temperature_2m": [45.0] * 96,
            "weather_code": [0] * 96,
        },
    }

    # 40-hour route: dep (+1h) + 12h shift + 40h journey = +53h -> must request >= 4 forecast_days
    route_a = _mock_osrm_route([(41.88, -87.63), (41.70, -90.0), (41.59, -93.62)], 2000.0, 40 * 3600.0, "I-80")

    def fake_geocode(val, field_name="location"):
        if "Chicago" in str(val):
            return LocationResult(lat=41.88, lon=-87.63, display_name="Chicago, IL")
        return LocationResult(lat=41.59, lon=-93.62, display_name="Des Moines, IA")

    osrm_calls = 0
    requested_forecast_days = []

    def fake_request_json(method, url, **kwargs):
        nonlocal osrm_calls
        if "/route/v1/" in url:
            osrm_calls += 1
            if osrm_calls == 1:
                return 200, {"code": "Ok", "routes": [route_a]}
            return 200, {"code": "Ok", "routes": []}
        if "open-meteo" in url:
            requested_forecast_days.append(kwargs["params"]["forecast_days"])
            lats = str(kwargs["params"]["latitude"]).split(",")
            return 200, (wx_payload if len(lats) == 1 else [wx_payload] * len(lats))
        raise AssertionError(f"Unexpected URL: {url}")

    with (
        patch("routing.views.geocode_location", side_effect=fake_geocode),
        patch("routing.services.routing.request_json", side_effect=fake_request_json),
        patch("routing.services.weather.request_json", side_effect=fake_request_json),
    ):
        resp = client.post(
            "/api/routes/analyze/",
            data=json.dumps(
                {
                    "origin": "Chicago, IL",
                    "destination": "Des Moines, IA",
                    "departure_time": dep.isoformat(),
                    "load_weight": 35000,
                    "interval_miles": 50,
                }
            ),
            content_type="application/json",
        )

    assert resp.status_code == 200
    body = resp.json()
    assert body["recommendation"]["has_verified_safe_route"] is False
    advisor = body["departure_window_advisor"]
    assert advisor["has_better_window"] is True
    assert advisor["shift_hours"] == 6
    assert advisor["baseline_eligible"] is False
    assert advisor["suggested_eligible"] is True
    assert advisor["becomes_eligible"] is True
    assert advisor["hazard_reduction_miles"]["no_travel"] > 0
    assert max(requested_forecast_days) >= 4
