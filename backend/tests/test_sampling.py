"""Tests for 10/25/50-mile checkpoint sampling, non-decreasing ETAs, and distance accounting."""

from datetime import datetime, timedelta, timezone

import pytest

from routing.exceptions import ValidationError
from routing.services.router import RouteVertex, TruckRouteOption
from routing.services.sampling import sample_checkpoints


def _make_two_speed_route(total_miles: float = 105.0) -> TruckRouteOption:
    # First 50 miles slow (3600s = 50 mph); next 55 miles faster (3300s = 60 mph)
    v0 = RouteVertex(lat=40.0, lon=-105.0, cumulative_miles=0.0, cumulative_seconds=0.0)
    v1 = RouteVertex(lat=40.5, lon=-104.0, cumulative_miles=50.0, cumulative_seconds=3600.0)
    v2 = RouteVertex(
        lat=41.0,
        lon=-103.0,
        cumulative_miles=total_miles,
        cumulative_seconds=3600.0 + ((total_miles - 50.0) / 60.0) * 3600.0,
    )
    return TruckRouteOption(
        route_id="r1",
        name="Test Route",
        total_miles=total_miles,
        total_seconds=v2.cumulative_seconds,
        vertices=[v0, v1, v2],
    )


@pytest.mark.parametrize("interval", [10, 25, 50])
def test_sampling_intervals_and_invariants(interval):
    dep = datetime(2026, 12, 15, 10, 0, tzinfo=timezone.utc)
    route = _make_two_speed_route(total_miles=105.0)
    cps = sample_checkpoints(route, interval_miles=interval, departure_dt_utc=dep)

    assert cps[0].is_origin is True
    assert cps[0].milepost == 0.0
    assert cps[0].cumulative_seconds == 0.0
    assert cps[0].eta_utc == dep

    assert cps[-1].is_destination is True
    assert cps[-1].milepost == pytest.approx(route.total_miles, abs=1e-4)
    assert cps[-1].segment_miles == 0.0
    assert cps[-1].eta_utc == dep + timedelta(seconds=round(route.total_seconds, 2))

    # Non-decreasing ETAs, strictly increasing for positive-duration segments
    for i in range(1, len(cps)):
        assert cps[i].eta_utc >= cps[i - 1].eta_utc
        if cps[i - 1].segment_miles > 0:
            assert cps[i].eta_utc > cps[i - 1].eta_utc

    # Exact total distance conservation without destination double-counting
    assert sum(cp.segment_miles for cp in cps) == pytest.approx(route.total_miles, abs=1e-3)


def test_100_mile_route_at_25_mile_intervals():
    dep = datetime(2026, 12, 15, 8, 0, tzinfo=timezone.utc)
    route = _make_two_speed_route(total_miles=100.0)
    cps = sample_checkpoints(route, interval_miles=25, departure_dt_utc=dep)
    assert [cp.milepost for cp in cps] == [0.0, 25.0, 50.0, 75.0, 100.0]
    assert [cp.segment_miles for cp in cps] == [25.0, 25.0, 25.0, 25.0, 0.0]

    # Segment-duration interpolation check:
    # At 25 mi (inside 0..50 mi leg at 50 mph), cumulative_seconds == 1800s (0.5h)
    assert cps[1].cumulative_seconds == pytest.approx(1800.0, abs=0.1)
    # At 50 mi, cumulative_seconds == 3600s (1.0h)
    assert cps[2].cumulative_seconds == pytest.approx(3600.0, abs=0.1)
    # At 75 mi (halfway through 50..100 mi leg at 60 mph), +1500s => 5100s
    assert cps[3].cumulative_seconds == pytest.approx(5100.0, abs=0.1)


def test_final_shorter_segment_105_miles():
    dep = datetime(2026, 12, 15, 8, 0, tzinfo=timezone.utc)
    route = _make_two_speed_route(total_miles=105.0)
    cps = sample_checkpoints(route, interval_miles=25, departure_dt_utc=dep)
    assert [cp.milepost for cp in cps] == [0.0, 25.0, 50.0, 75.0, 100.0, 105.0]
    assert [cp.segment_miles for cp in cps] == [25.0, 25.0, 25.0, 25.0, 5.0, 0.0]


def test_zero_duration_segment_keeps_non_decreasing_eta():
    dep = datetime(2026, 12, 15, 8, 0, tzinfo=timezone.utc)
    verts = [
        RouteVertex(lat=40.0, lon=-100.0, cumulative_miles=0.0, cumulative_seconds=0.0),
        RouteVertex(lat=40.1, lon=-100.0, cumulative_miles=10.0, cumulative_seconds=0.0),
        RouteVertex(lat=40.2, lon=-100.0, cumulative_miles=20.0, cumulative_seconds=600.0),
    ]
    route = TruckRouteOption(
        route_id="r", name="R", total_miles=20.0, total_seconds=600.0, vertices=verts
    )
    cps = sample_checkpoints(route, interval_miles=10, departure_dt_utc=dep)
    assert cps[1].eta_utc == cps[0].eta_utc
    assert cps[2].eta_utc > cps[1].eta_utc


def test_unsupported_interval_rejected():
    dep = datetime(2026, 12, 15, 8, 0, tzinfo=timezone.utc)
    route = _make_two_speed_route(total_miles=100.0)
    with pytest.raises(ValidationError):
        sample_checkpoints(route, interval_miles=15, departure_dt_utc=dep)
