"""Corridor 0–48 hour weather heatmap grid generator."""

from __future__ import annotations

import math
from datetime import datetime, timedelta, timezone
from typing import Any

from django.conf import settings

from routing.engine.risk import RISK_INTENSITY, RISK_SCORE, classify_rain, classify_snow, classify_wind
from routing.services.routing import RouteOption, RouteVertex, haversine_miles
from routing.services.weather import HourlyLocationSeries, fetch_hourly_weather_batch

FORECAST_HOURS_COUNT = 49  # 0h through 48h inclusive


def _offset_lat_lon(
    lat: float,
    lon: float,
    bearing_rad: float,
    distance_miles: float,
) -> tuple[float, float]:
    """Approximate coordinate offset along a bearing by `distance_miles`."""
    d_lat = (distance_miles / 69.0) * math.cos(bearing_rad)
    cos_lat = max(0.15, math.cos(math.radians(lat)))
    d_lon = (distance_miles / (69.0 * cos_lat)) * math.sin(bearing_rad)
    new_lat = max(-85.0, min(85.0, lat + d_lat))
    new_lon = ((lon + d_lon + 180.0) % 360.0) - 180.0
    return new_lat, new_lon


def sample_corridor_grid(routes: list[RouteOption]) -> list[tuple[float, float]]:
    """Build an adaptively spaced corridor grid covering all returned valid routes."""
    if not routes:
        return []

    max_miles = max(r.total_miles for r in routes)
    along_spacing = max(8.0, min(60.0, max_miles / 14.0))
    lateral_offset = max(8.0, min(28.0, along_spacing * 0.7))
    dedup_radius = along_spacing * 0.55

    candidates: list[tuple[float, float]] = []

    for route in routes:
        verts: list[RouteVertex] = route.vertices
        if len(verts) < 2:
            continue
        target_mile = 0.0
        idx = 0
        while target_mile <= route.total_miles + 1e-6:
            clamped = min(target_mile, route.total_miles)
            while idx < len(verts) - 2 and verts[idx + 1].cumulative_miles < clamped:
                idx += 1
            v0, v1 = verts[idx], verts[idx + 1]
            span = v1.cumulative_miles - v0.cumulative_miles
            t = max(0.0, min(1.0, (clamped - v0.cumulative_miles) / span)) if span > 1e-9 else 0.0
            lat = v0.lat + t * (v1.lat - v0.lat)
            lon = v0.lon + t * (v1.lon - v0.lon)

            bearing = math.atan2(
                (v1.lon - v0.lon) * math.cos(math.radians(lat)),
                v1.lat - v0.lat,
            )
            candidates.append((lat, lon))
            candidates.append(_offset_lat_lon(lat, lon, bearing + math.pi / 2.0, lateral_offset))
            candidates.append(_offset_lat_lon(lat, lon, bearing - math.pi / 2.0, lateral_offset))

            if clamped >= route.total_miles:
                break
            target_mile += along_spacing

    deduped: list[tuple[float, float]] = []
    for lat, lon in candidates:
        if not any(
            haversine_miles(lat, lon, dlat, dlon) < dedup_radius for dlat, dlon in deduped
        ):
            deduped.append((round(lat, 4), round(lon, 4)))

    max_points = int(settings.HEATMAP_MAX_POINTS)
    if len(deduped) > max_points:
        step = len(deduped) / max_points
        deduped = [deduped[int(i * step)] for i in range(max_points)]

    return deduped


def build_corridor_heatmap(
    routes: list[RouteOption],
    departure_dt_utc: datetime,
    load_weight_lb: float,
    *,
    past_days: int = 0,
    forecast_days: int | None = None,
    prefetched_grid: tuple[list[tuple[float, float]], list[HourlyLocationSeries]] | None = None,
) -> dict[str, Any]:
    """Generate a 49-frame (0–48h) corridor weather heatmap payload without fabricating missing data."""
    dep_utc = departure_dt_utc.astimezone(timezone.utc)
    if prefetched_grid is not None:
        grid_coords, series_list = prefetched_grid
    else:
        grid_coords = sample_corridor_grid(routes)
        series_list = (
            fetch_hourly_weather_batch(
                grid_coords,
                past_days=past_days,
                forecast_days=forecast_days,
            )
            if grid_coords
            else []
        )

    if not grid_coords:
        return {
            "points": [],
            "frames": [
                {
                    "hour_offset": h,
                    "timestamp_utc": (dep_utc + timedelta(hours=h)).isoformat(),
                    "available_points_count": 0,
                    "total_points_count": 0,
                    "metrics": {"risk": [], "wind": [], "rain": [], "snow": []},
                }
                for h in range(FORECAST_HOURS_COUNT)
            ],
        }

    total_points = len(grid_coords)
    frames: list[dict[str, Any]] = []

    for hour_offset in range(FORECAST_HOURS_COUNT):
        target_dt = dep_utc + timedelta(hours=hour_offset)
        risk_vals: list[float | None] = []
        wind_vals: list[float | None] = []
        rain_vals: list[float | None] = []
        snow_vals: list[float | None] = []
        available_count = 0

        for p_idx in range(total_points):
            obs = series_list[p_idx].sample_at(target_dt)
            if (
                obs.status != "available"
                or obs.wind_mph is None
                or obs.rain_in_hr is None
                or obs.snow_in_hr is None
            ):
                risk_vals.append(None)
                wind_vals.append(None)
                rain_vals.append(None)
                snow_vals.append(None)
                continue

            available_count += 1
            w_risk, _ = classify_wind(obs.wind_mph, load_weight_lb)
            r_risk = classify_rain(obs.rain_in_hr)
            s_risk = classify_snow(obs.snow_in_hr)
            combined = max((w_risk, r_risk, s_risk), key=RISK_SCORE.__getitem__)

            risk_vals.append(RISK_INTENSITY[combined])
            wind_vals.append(round(obs.wind_mph, 1))
            rain_vals.append(round(obs.rain_in_hr, 3))
            snow_vals.append(round(obs.snow_in_hr, 3))

        frames.append(
            {
                "hour_offset": hour_offset,
                "timestamp_utc": target_dt.isoformat(),
                "available_points_count": available_count,
                "total_points_count": total_points,
                "metrics": {
                    "risk": risk_vals,
                    "wind": wind_vals,
                    "rain": rain_vals,
                    "snow": snow_vals,
                },
            }
        )

    return {
        "points": [[round(lon, 4), round(lat, 4)] for lat, lon in grid_coords],
        "frames": frames,
    }
