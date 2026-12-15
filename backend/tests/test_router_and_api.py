"""Tests for Valhalla route decoding/validation, heatmap frames, and Django API validation."""

import json
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

import pytest
from django.test import Client

from routing.services.geocoding import LocationResult
from routing.services.router import fetch_truck_routes


def _encode_polyline6(coords: list[tuple[float, float]]) -> str:
    out = []
    prev_lat = 0
    prev_lon = 0
    for lat, lon in coords:
        ilat = round(lat * 1e6)
        ilon = round(lon * 1e6)
        for delta in (ilat - prev_lat, ilon - prev_lon):
            v = ~(delta << 1) if delta < 0 else (delta << 1)
            while v >= 0x20:
                out.append(chr((0x20 | (v & 0x1F)) + 63))
                v >>= 5
            out.append(chr(v + 63))
        prev_lat = ilat
        prev_lon = ilon
    return "".join(out)


def _mock_valhalla_trip(coords, miles, seconds, street="I-80"):
    return {
        "summary": {"length": miles, "time": seconds},
        "legs": [
            {
                "shape": _encode_polyline6(coords),
                "summary": {"length": miles, "time": seconds},
                "maneuvers": [
                    {
                        "begin_shape_index": 0,
                        "end_shape_index": len(coords) - 1,
                        "length": miles,
                        "time": seconds,
                        "street_names": [street],
                    }
                ],
            }
        ],
    }


def test_valhalla_gvw_uses_configurable_tare_and_handles_fewer_than_3_routes(settings):
    settings.TRUCK_TARE_WEIGHT_LB = 35_000.0
    origin = LocationResult(lat=41.88, lon=-87.63, display_name="Chicago, IL")
    dest = LocationResult(lat=41.59, lon=-93.62, display_name="Des Moines, IA")

    trip1 = _mock_valhalla_trip([(41.88, -87.63), (41.70, -90.50), (41.59, -93.62)], 330.0, 18000.0, "I-80")
    # Near-duplicate alternate should be deduplicated, leaving 1 route + graceful notice
    trip_dup = _mock_valhalla_trip([(41.88, -87.63), (41.70, -90.50), (41.59, -93.62)], 330.0, 18000.0, "I-80")

    captured_body = {}

    def fake_request(method, url, *, json_body=None, **kwargs):
        captured_body.update(json_body or {})
        return 200, {"trip": trip1, "alternates": [{"trip": trip_dup}]}

    with patch("routing.services.router.request_json", side_effect=fake_request):
        res = fetch_truck_routes(origin, dest, load_weight_lb=42_000.0)

    assert res.is_truck_aware is True
    assert res.tare_weight_lb == 35_000.0
    assert res.gross_weight_lb == 77_000.0
    assert captured_body["costing"] == "truck"
    assert captured_body["costing_options"]["truck"]["weight"] == pytest.approx(77_000.0 * 0.00045359237, abs=0.05)
    assert len(res.routes) == 1
    assert res.route_notice is not None
    assert "Only 1 genuinely distinct truck-legal route was returned" in res.route_notice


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

    # Naive departure datetime without timezone
    r4 = client.post(
        "/api/routes/analyze/",
        data=json.dumps(
            {"origin": "Chicago, IL", "destination": "Denver, CO", "departure_time": "2026-12-15T12:00:00", "load_weight": 35000, "interval_miles": 25}
        ),
        content_type="application/json",
    )
    assert r4.status_code == 400


def test_api_analyze_end_to_end_mocked():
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

    trip_a = _mock_valhalla_trip([(41.88, -87.63), (41.70, -90.0), (41.59, -93.62)], 300.0, 18000.0, "I-80")
    trip_b = _mock_valhalla_trip([(41.88, -87.63), (42.50, -90.5), (41.59, -93.62)], 320.0, 19500.0, "I-88")

    def fake_geocode(val, field_name="location"):
        if "Chicago" in str(val):
            return LocationResult(lat=41.88, lon=-87.63, display_name="Chicago, IL")
        return LocationResult(lat=41.59, lon=-93.62, display_name="Des Moines, IA")

    def fake_request_json(method, url, **kwargs):
        if "/route" in url:
            return 200, {"trip": trip_a, "alternates": [{"trip": trip_b}]}
        if "open-meteo" in url:
            lats = str(kwargs["params"]["latitude"]).split(",")
            return 200, (wx_payload_calm if len(lats) == 1 else [wx_payload_calm] * len(lats))
        raise AssertionError(f"Unexpected URL: {url}")

    with (
        patch("routing.views.geocode_location", side_effect=fake_geocode),
        patch("routing.services.router.request_json", side_effect=fake_request_json),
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
    assert body["is_truck_aware"] is True
    assert len(body["routes"]) == 2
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


def test_valhalla_distance_limit_error_handled_clearly():
    from routing.exceptions import ValidationError

    origin = LocationResult(lat=8.0883, lon=77.5385, display_name="Kanniyakumari, India")
    dest = LocationResult(lat=32.7266, lon=74.8570, display_name="Jammu, India")

    with patch(
        "routing.services.router.request_json",
        return_value=(
            400,
            {"error_code": 154, "error": "Path distance exceeds the max distance limit: 1500000 meters"},
        ),
    ):
        with pytest.raises(ValidationError) as exc_info:
            fetch_truck_routes(origin, dest, load_weight_lb=4500.0)
        assert exc_info.value.code == "route_distance_limit_exceeded"
        assert "1,500 km" in exc_info.value.message
