"""Segment-annotation checkpoint sampling and non-decreasing ETA interpolation."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

from routing.exceptions import ValidationError
from routing.services.routing import RouteOption, RouteVertex

ALLOWED_INTERVAL_MILES = (10, 25, 50)


@dataclass(frozen=True)
class Checkpoint:
    index: int
    lat: float
    lon: float
    milepost: float
    segment_miles: float
    cumulative_seconds: float
    eta_utc: datetime
    eta_iso: str
    is_origin: bool
    is_destination: bool


def _interpolate_along_vertices(
    vertices: list[RouteVertex],
    target_mile: float,
    start_hint: int = 0,
) -> tuple[float, float, float, int]:
    """Locate `target_mile` along route vertices and linearly interpolate (lat, lon, seconds)."""
    n = len(vertices)
    if target_mile <= vertices[0].cumulative_miles:
        v0 = vertices[0]
        return v0.lat, v0.lon, v0.cumulative_seconds, 0
    if target_mile >= vertices[-1].cumulative_miles:
        vn = vertices[-1]
        return vn.lat, vn.lon, vn.cumulative_seconds, max(0, n - 2)

    idx = max(0, min(start_hint, n - 2))
    while idx < n - 2 and vertices[idx + 1].cumulative_miles < target_mile:
        idx += 1

    v0 = vertices[idx]
    v1 = vertices[idx + 1]
    span_miles = v1.cumulative_miles - v0.cumulative_miles
    if span_miles <= 1e-12:
        return v1.lat, v1.lon, v1.cumulative_seconds, idx

    t = max(0.0, min(1.0, (target_mile - v0.cumulative_miles) / span_miles))
    lat = v0.lat + t * (v1.lat - v0.lat)
    lon = v0.lon + t * (v1.lon - v0.lon)
    cum_secs = v0.cumulative_seconds + t * (v1.cumulative_seconds - v0.cumulative_seconds)
    return lat, lon, cum_secs, idx


def sample_checkpoints(
    route: RouteOption,
    interval_miles: int,
    departure_dt_utc: datetime,
) -> list[Checkpoint]:
    """Sample route checkpoints every `interval_miles` (10 / 25 / 50) using OSRM annotations.

    Invariants:
    - Origin (0.0 mi) has `eta_utc == departure_dt_utc` and `cumulative_seconds == 0.0`.
    - ETAs are non-decreasing (`eta[i] >= eta[i-1]`) and strictly increase for positive-duration
      travel segments (`delta_seconds > 0`).
    - Destination (`total_miles`) has its own final ETA equal to
      `departure_dt_utc + timedelta(seconds=route.total_seconds)` and `segment_miles == 0.0`.
    - Sum of `cp.segment_miles` across all checkpoints equals `route.total_miles`.
    """
    if interval_miles not in ALLOWED_INTERVAL_MILES:
        raise ValidationError(
            f"Unsupported checkpoint interval '{interval_miles}'. Must be one of {ALLOWED_INTERVAL_MILES}."
        )
    if departure_dt_utc.tzinfo is None:
        raise ValidationError("Departure datetime must be timezone-aware.")

    dep_utc = departure_dt_utc.astimezone(timezone.utc)
    vertices = route.vertices
    if len(vertices) < 2 or route.total_miles <= 0.0:
        raise ValidationError("Route geometry is empty or has non-positive distance.")

    total_miles = vertices[-1].cumulative_miles
    total_seconds = vertices[-1].cumulative_seconds

    mileposts: list[float] = [0.0]
    next_mile = float(interval_miles)
    while next_mile < total_miles - 1e-6:
        mileposts.append(next_mile)
        next_mile += float(interval_miles)
    mileposts.append(total_miles)

    raw_samples: list[tuple[float, float, float, float]] = []
    hint = 0
    prev_secs = 0.0

    for i, mp in enumerate(mileposts):
        if i == 0:
            lat, lon, cum_secs = vertices[0].lat, vertices[0].lon, 0.0
        elif i == len(mileposts) - 1:
            lat, lon, cum_secs = vertices[-1].lat, vertices[-1].lon, total_seconds
        else:
            lat, lon, cum_secs, hint = _interpolate_along_vertices(vertices, mp, start_hint=hint)

        if cum_secs < prev_secs:
            cum_secs = prev_secs
        prev_secs = cum_secs
        raw_samples.append((mp, lat, lon, cum_secs))

    checkpoints: list[Checkpoint] = []
    last_idx = len(raw_samples) - 1
    for i, (mp, lat, lon, cum_secs) in enumerate(raw_samples):
        seg_miles = (raw_samples[i + 1][0] - mp) if i < last_idx else 0.0
        eta_utc = dep_utc + timedelta(seconds=cum_secs)
        checkpoints.append(
            Checkpoint(
                index=i,
                lat=lat,
                lon=lon,
                milepost=round(mp, 4),
                segment_miles=round(max(0.0, seg_miles), 4),
                cumulative_seconds=round(cum_secs, 2),
                eta_utc=eta_utc,
                eta_iso=eta_utc.isoformat(),
                is_origin=(i == 0),
                is_destination=(i == last_idx),
            )
        )

    return checkpoints
