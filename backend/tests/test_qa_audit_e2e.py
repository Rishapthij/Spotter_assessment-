"""Comprehensive QA audit & end-to-end scenario tests for RouteCast Phases 2-10."""

from __future__ import annotations

import json
import math
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

import pytest
from django.core.cache import cache
from django.test import Client, override_settings

from routing.exceptions import UpstreamAPIError, ValidationError
from routing.services.geocoding import LocationResult, autocomplete_location, geocode_location
from routing.services.routing import RouteFetchResult, RouteOption, RouteVertex, fetch_routes
from routing.services.weather import HourlyLocationSeries, fetch_hourly_weather_batch
from routing.validators import MAX_CARGO_LOAD_WEIGHT_LB, resolve_departure_datetime, validate_analyze_payload


TEST_CACHES = {
    "default": {
        "BACKEND": "django.core.cache.backends.locmem.LocMemCache",
        "LOCATION": "qa-audit-cache",
    }
}


def _make_series(
    start_utc: datetime,
    hours: int,
    *,
    wind_fn=None,
    rain_fn=None,
    snow_fn=None,
    missing_hours: set[int] | None = None,
    provider: str = "open_meteo",
) -> HourlyLocationSeries:
    times: list[datetime] = []
    wind_mph: list[float | None] = []
    wind_gusts_mph: list[float | None] = []
    rain_in_hr: list[float | None] = []
    snow_in_hr: list[float | None] = []
    temperature_f: list[float | None] = []
    weather_code: list[int | None] = []

    base = start_utc.replace(minute=0, second=0, microsecond=0)
    missing = missing_hours or set()
    for h in range(hours):
        times.append(base + timedelta(hours=h))
        if h in missing:
            wind_mph.append(None)
            wind_gusts_mph.append(None)
            rain_in_hr.append(None)
            snow_in_hr.append(None)
            temperature_f.append(None)
            weather_code.append(None)
        else:
            w = float(wind_fn(h) if wind_fn else 12.0)
            wind_mph.append(w)
            wind_gusts_mph.append(w + 6.0)
            rain_in_hr.append(float(rain_fn(h) if rain_fn else 0.0))
            snow_in_hr.append(float(snow_fn(h) if snow_fn else 0.0))
            temperature_f.append(42.0)
            weather_code.append(0)

    return HourlyLocationSeries(
        times=times,
        wind_mph=wind_mph,
        wind_gusts_mph=wind_gusts_mph,
        rain_in_hr=rain_in_hr,
        snow_in_hr=snow_in_hr,
        temperature_f=temperature_f,
        weather_code=weather_code,
        provider=provider,
    )


# ---------------------------------------------------------------------------
# Phase 2: Input validation edge cases
# ---------------------------------------------------------------------------


def test_phase2_cargo_weight_and_interval_validation():
    dep = (datetime.now(timezone.utc) + timedelta(hours=2)).strftime("%Y-%m-%dT%H:%M:%SZ")

    req_min = validate_analyze_payload(
        {
            "origin": "41.8781, -87.6298",
            "destination": "39.7392, -104.9903",
            "departure_time": dep,
            "load_weight": 1,
            "interval_miles": 10,
        }
    )
    assert req_min.load_weight_lb == 1.0
    assert req_min.interval_miles == 10

    req_max = validate_analyze_payload(
        {
            "origin": "41.8781, -87.6298",
            "destination": "39.7392, -104.9903",
            "departure_time": dep,
            "load_weight": MAX_CARGO_LOAD_WEIGHT_LB,
            "interval_miles": 50,
        }
    )
    assert req_max.load_weight_lb == MAX_CARGO_LOAD_WEIGHT_LB
    assert req_max.interval_miles == 50

    for bad_weight in (0, -100, MAX_CARGO_LOAD_WEIGHT_LB + 1, "abc", float("nan")):
        with pytest.raises(ValidationError):
            validate_analyze_payload(
                {
                    "origin": "Chicago, IL",
                    "destination": "Denver, CO",
                    "departure_time": dep,
                    "load_weight": bad_weight,
                    "interval_miles": 25,
                }
            )

    with pytest.raises(ValidationError):
        validate_analyze_payload(
            {
                "origin": "Chicago, IL",
                "destination": "Denver, CO",
                "departure_time": dep,
                "load_weight": 35000,
                "interval_miles": 15,
            }
        )


def test_phase2_malformed_coords_dst_and_same_origin_dest():
    client = Client()

    # Identical origin/destination rejection via coordinate distance check without calling external geocoder
    with patch("routing.services.geocoding.request_json") as mock_geo:
        mock_geo.side_effect = AssertionError("Coordinate strings should not call geocoding API")
        same_resp = client.post(
            "/api/routes/analyze/",
            data=json.dumps(
                {
                    "origin": "41.87810, -87.62980",
                    "destination": "41.87815, -87.62985",
                    "departure_time": (datetime.now(timezone.utc) + timedelta(hours=1)).isoformat(),
                    "load_weight": 25000,
                    "interval_miles": 25,
                }
            ),
            content_type="application/json",
        )
        assert same_resp.status_code == 400
        err_msg = same_resp.json()["error"]["message"].lower()
        assert "same location" in err_msg or "0.5 miles" in err_msg

    # Out-of-range coordinate string must fail cleanly with 400
    bad_coord_resp = client.post(
        "/api/routes/analyze/",
        data=json.dumps(
            {
                "origin": "95.0, -87.0",
                "destination": "39.7392, -104.9903",
                "departure_time": (datetime.now(timezone.utc) + timedelta(hours=1)).isoformat(),
                "load_weight": 30000,
                "interval_miles": 25,
            }
        ),
        content_type="application/json",
    )
    assert bad_coord_resp.status_code == 400

    # Naive timestamp localized with origin timezone DST rules (CDT = UTC-5 in July)
    req_dst = validate_analyze_payload(
        {
            "origin": "Chicago, IL",
            "destination": "Denver, CO",
            "departure_time": "2026-07-15T12:00",
            "load_weight": 35000,
            "interval_miles": 25,
        }
    )
    resolved_dst = resolve_departure_datetime(req_dst.departure_raw, origin_timezone_name="America/Chicago")
    assert resolved_dst == datetime(2026, 7, 15, 17, 0, tzinfo=timezone.utc)


# ---------------------------------------------------------------------------
# Phase 3: Geocoding fallback, rate limiting, OSRM malformed/error handling
# ---------------------------------------------------------------------------


@override_settings(CACHES=TEST_CACHES)
def test_phase3_geocoding_primary_and_nominatim_fallback_rate_limit():
    cache.clear()
    calls: list[str] = []

    def fake_request(method, url, **kwargs):
        calls.append(url)
        if "geocoding-api.open-meteo.com" in url:
            raise UpstreamAPIError("Open-Meteo geo down", status_code=503, code="upstream_http_error")
        return 200, [
            {
                "display_name": "Denver, Colorado, United States",
                "lat": "39.7392",
                "lon": "-104.9903",
                "name": "Denver",
            }
        ]

    with (
        patch("routing.services.geocoding.request_json", side_effect=fake_request),
        patch("routing.services.geocoding.time.sleep") as mock_sleep,
    ):
        loc1 = geocode_location("Denver, CO")
        loc2 = geocode_location("Denver Alt Query")

    assert loc1.lat == pytest.approx(39.7392)
    assert loc2.lat == pytest.approx(39.7392)
    assert any("open-meteo" in u for u in calls)
    assert any("nominatim" in u for u in calls)
    assert mock_sleep.call_count >= 1


@override_settings(CACHES=TEST_CACHES)
def test_phase3_suggest_short_query_and_osrm_malformed_handling():
    cache.clear()
    with pytest.raises(ValidationError):
        autocomplete_location("a")
    assert Client().get("/api/locations/suggest/?q=a").status_code == 400

    origin = LocationResult(lat=41.8781, lon=-87.6298, display_name="Chicago, IL")
    dest = LocationResult(lat=39.7392, lon=-104.9903, display_name="Denver, CO")

    with patch("routing.services.routing._query_osrm") as mock_osrm:
        mock_osrm.return_value = {"code": "Ok", "routes": [{"distance": 1000, "duration": 100, "geometry": {}}]}
        with pytest.raises(UpstreamAPIError):
            fetch_routes(origin, dest)


# ---------------------------------------------------------------------------
# Phase 4: Spatial snapping, caching, and missing weather handling
# ---------------------------------------------------------------------------


@override_settings(CACHES=TEST_CACHES)
def test_phase4_weather_coordinate_snapping_and_cache_reuse():
    cache.clear()
    fetch_calls = 0

    def fake_request(method, url, **kwargs):
        nonlocal fetch_calls
        fetch_calls += 1
        return 200, {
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
                "time": ["2026-12-18T00:00", "2026-12-18T01:00"],
                "wind_speed_10m": [15.0, 18.0],
                "wind_gusts_10m": [20.0, 22.0],
                "rain": [0.0, 0.0],
                "snowfall": [0.0, 0.0],
                "temperature_2m": [35.0, 35.0],
                "weather_code": [0, 0],
            },
        }

    with patch("routing.services.weather.request_json", side_effect=fake_request):
        s1 = fetch_hourly_weather_batch([(40.01, -105.01), (40.02, -105.02)], past_days=0, forecast_days=3)
        s2 = fetch_hourly_weather_batch([(40.01, -105.01)], past_days=0, forecast_days=3)

    assert len(s1) == 2
    assert len(s2) == 1
    assert fetch_calls == 1


# ---------------------------------------------------------------------------
# Phase 10: Realistic 8 backend E2E trip scenarios + heatmap & advisor checks
# ---------------------------------------------------------------------------


def _run_mocked_analyze(
    *,
    dep_utc: datetime,
    load_weight_lb: float,
    routes_builder,
    weather_builder,
    interval_miles: int = 25,
) -> tuple[int, dict]:
    cache.clear()
    client = Client()
    origin = LocationResult(lat=41.88, lon=-87.63, display_name="Chicago, IL")
    dest = LocationResult(lat=39.74, lon=-104.99, display_name="Denver, CO")

    route_fetch = routes_builder(origin, dest)

    def fake_geocode(q: str, **kw) -> LocationResult:
        return origin if "Chicago" in str(q) else dest

    with (
        patch("routing.views.geocode_location", side_effect=fake_geocode),
        patch("routing.views.fetch_routes", return_value=route_fetch),
        patch("routing.views.fetch_hourly_weather_batch", side_effect=weather_builder),
    ):
        resp = client.post(
            "/api/routes/analyze/",
            data=json.dumps(
                {
                    "origin": "Chicago, IL",
                    "destination": "Denver, CO",
                    "departure_time": dep_utc.strftime("%Y-%m-%dT%H:%M:%SZ"),
                    "load_weight": load_weight_lb,
                    "interval_miles": interval_miles,
                }
            ),
            content_type="application/json",
        )
    return resp.status_code, resp.json()


def _build_two_or_three_routes(
    origin: LocationResult,
    dest: LocationResult,
    miles_list=(100.0, 120.0, 140.0),
    hours_list=(2.0, 2.5, 3.0),
) -> RouteFetchResult:
    opts = []
    labels = ["Route A (I-80)", "Route B (I-70)", "Route C (US-30)"]
    for idx, (miles, hrs) in enumerate(zip(miles_list, hours_list)):
        verts = []
        steps = 4
        for s in range(steps + 1):
            t = s / steps
            lat_offset = (idx - 1) * 0.8 * math.sin(math.pi * t)
            verts.append(
                RouteVertex(
                    lat=origin.lat + (dest.lat - origin.lat) * t + lat_offset,
                    lon=origin.lon + (dest.lon - origin.lon) * t,
                    cumulative_miles=miles * t,
                    cumulative_seconds=hrs * 3600.0 * t,
                )
            )
        opts.append(
            RouteOption(
                route_id=f"route_{idx + 1}",
                name=labels[idx],
                total_miles=miles,
                total_seconds=hrs * 3600.0,
                vertices=verts,
                is_truck_aware=False,
            )
        )
    return RouteFetchResult(routes=opts, requested_count=3, is_truck_aware=False, route_notice="OSRM driving notice")


@override_settings(CACHES=TEST_CACHES)
def test_phase10_scenarios_1_to_4_clear_heavy_dest_and_low_coverage():
    dep = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0) + timedelta(hours=1)

    # Scenario 1: Clear-weather trip
    status1, data1 = _run_mocked_analyze(
        dep_utc=dep,
        load_weight_lb=20000,
        routes_builder=_build_two_or_three_routes,
        weather_builder=lambda coords, **kw: [_make_series(dep, 72, wind_fn=lambda h: 12.0) for _ in coords],
    )
    assert status1 == 200
    assert data1["recommendation"]["eligibility_status"] == "verified_safe"
    assert data1["recommendation"]["recommended_route_id"] == "route_1"
    assert len(data1["heatmap"]["frames"]) == 49
    assert data1["routes"][0]["risk_miles"]["low"] == pytest.approx(100.0, abs=0.1)

    # Scenario 2: Heavy cargo (>40k lb) with 38 mph wind along route_1 -> Severe; route_2 stays 18 mph -> Low wins
    def w_heavy(coords, **kw):
        out = []
        for la, lo in coords:
            is_r1 = la < 40.5 and -99.0 < lo < -93.0
            out.append(_make_series(dep, 72, wind_fn=(lambda h, r1=is_r1: 38.0 if r1 else 18.0)))
        return out

    status2, data2 = _run_mocked_analyze(
        dep_utc=dep,
        load_weight_lb=45000,
        routes_builder=_build_two_or_three_routes,
        weather_builder=w_heavy,
    )
    assert status2 == 200
    r1 = next(r for r in data2["routes"] if r["route_id"] == "route_1")
    assert r1["risk_miles"]["severe"] > 0
    assert data2["recommendation"]["recommended_route_id"] != "route_1"
    assert any("wind" in b.lower() or "severe" in b.lower() for b in data2["recommendation"]["explanation_bullets"])

    # Scenario 3: Destination experiencing No Travel (only exact destination coordinate has 60 mph wind)
    def w_dest_storm(coords, **kw):
        out = []
        for la, lo in coords:
            near_dest = abs(la - 39.74) < 0.05 and abs(lo - (-104.99)) < 0.05
            out.append(_make_series(dep, 72, wind_fn=(lambda h, nd=near_dest: 60.0 if nd else 10.0)))
        return out

    status3, data3 = _run_mocked_analyze(
        dep_utc=dep,
        load_weight_lb=20000,
        routes_builder=_build_two_or_three_routes,
        weather_builder=w_dest_storm,
    )
    assert status3 == 200
    assert data3["recommendation"]["recommended_route_id"] is None
    assert data3["recommendation"]["eligibility_status"] == "no_safe_route"
    for rt in data3["routes"]:
        assert rt["endpoint_hazards"]["destination_risk"] == "No Travel"
        assert rt["risk_miles"]["no_travel"] == 0.0

    # Scenario 4: Weather coverage below 80% on route_1 only -> route_2 (100% coverage) recommended
    def w_partial_cov(coords, **kw):
        out = []
        for la, lo in coords:
            is_r1 = la < 40.5 and -99.0 < lo < -93.0
            out.append(_make_series(dep, 72, missing_hours=set(range(72)) if is_r1 else None))
        return out

    status4, data4 = _run_mocked_analyze(
        dep_utc=dep,
        load_weight_lb=20000,
        routes_builder=_build_two_or_three_routes,
        weather_builder=w_partial_cov,
    )
    assert status4 == 200
    r1_cov = next(r for r in data4["routes"] if r["route_id"] == "route_1")
    assert r1_cov["weather_coverage_pct"] < 80.0
    assert r1_cov["has_sufficient_coverage"] is False
    assert data4["recommendation"]["recommended_route_id"] == "route_2"


@override_settings(CACHES=TEST_CACHES)
def test_phase10_scenarios_5_to_8_advisor_ineligible_fallback_and_long_distance():
    dep = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0) + timedelta(hours=1)

    # Scenario 5: All routes currently have No Travel for h in [0..3], clear after h >= 4
    status5, data5 = _run_mocked_analyze(
        dep_utc=dep,
        load_weight_lb=35000,
        routes_builder=_build_two_or_three_routes,
        weather_builder=lambda coords, **kw: [
            _make_series(dep, 72, wind_fn=lambda h: 52.0 if h < 4 else 14.0) for _ in coords
        ],
    )
    assert status5 == 200
    advisor5 = data5["departure_window_advisor"]
    assert advisor5["has_better_window"] is True
    assert advisor5["shift_hours"] in (4, 6, 12)
    assert advisor5["becomes_eligible"] is True
    assert advisor5["hazard_reduction_miles"]["no_travel"] > 0

    # Scenario 6: All 3 routes permanently No Travel across entire window
    status6, data6 = _run_mocked_analyze(
        dep_utc=dep,
        load_weight_lb=45000,
        routes_builder=_build_two_or_three_routes,
        weather_builder=lambda coords, **kw: [_make_series(dep, 72, wind_fn=lambda h: 65.0) for _ in coords],
    )
    assert status6 == 200
    assert data6["recommendation"]["recommended_route_id"] is None
    assert data6["recommendation"]["eligibility_status"] == "no_safe_route"
    assert data6["departure_window_advisor"]["has_better_window"] is False

    # Scenario 7: Provider fallback notice propagated cleanly in API payload
    status7, data7 = _run_mocked_analyze(
        dep_utc=dep,
        load_weight_lb=25000,
        routes_builder=_build_two_or_three_routes,
        weather_builder=lambda coords, **kw: [
            _make_series(dep, 72, wind_fn=lambda h: 15.0, provider="met_no") for _ in coords
        ],
    )
    assert status7 == 200
    assert "met norway" in (data7["weather_notice"] or "").lower()

    # Scenario 8: Long-distance trip (>12h) with evolving storm & missing heatmap cell never treated as 0
    status8, data8 = _run_mocked_analyze(
        dep_utc=dep,
        load_weight_lb=30000,
        routes_builder=lambda o, d: _build_two_or_three_routes(
            o, d, miles_list=(650.0, 700.0, 750.0), hours_list=(12.0, 13.0, 14.0)
        ),
        weather_builder=lambda coords, **kw: [
            _make_series(
                dep,
                72,
                wind_fn=lambda h: 10.0 if h < 6 else (40.0 if h < 16 else 15.0),
                missing_hours={24} if abs(la - 40.5) < 0.5 else None,
            )
            for la, lo in coords
        ],
        interval_miles=50,
    )
    assert status8 == 200
    frames = data8["heatmap"]["frames"]
    assert len(frames) == 49
    max_risk_h0 = max((v or 0.0) for v in frames[0]["metrics"]["risk"])
    max_risk_h10 = max((v or 0.0) for v in frames[10]["metrics"]["risk"])
    assert max_risk_h10 > max_risk_h0
    missing_indices_h24 = [idx for idx, w in enumerate(frames[24]["metrics"]["wind"]) if w is None]
    assert len(missing_indices_h24) > 0
    for idx in missing_indices_h24:
        assert frames[24]["metrics"]["risk"][idx] is None
