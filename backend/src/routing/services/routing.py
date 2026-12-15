"""OSRM routing service with segment annotations, similarity deduplication, and waypoint fallback."""

from __future__ import annotations

import hashlib
import json
import math
from dataclasses import dataclass
from typing import Any

from django.conf import settings
from django.core.cache import cache

from routing.exceptions import UpstreamAPIError, ValidationError
from routing.services.geocoding import LocationResult
from routing.services.http_client import request_json

EARTH_RADIUS_MILES = 3958.7613
METERS_PER_MILE = 1609.344
MAX_ENDPOINT_SNAP_MILES = 50.0


@dataclass(frozen=True)
class RouteVertex:
    lat: float
    lon: float
    cumulative_miles: float
    cumulative_seconds: float


@dataclass(frozen=True)
class RouteOption:
    route_id: str
    name: str
    total_miles: float
    total_seconds: float
    vertices: list[RouteVertex]
    is_truck_aware: bool = False


@dataclass(frozen=True)
class RouteFetchResult:
    routes: list[RouteOption]
    requested_count: int
    is_truck_aware: bool
    route_notice: str | None


def haversine_miles(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Great-circle distance in statute miles between two WGS84 coordinates."""
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    dphi = math.radians(lat2 - lat1)
    dlambda = math.radians(lon2 - lon1)
    a = (
        math.sin(dphi / 2.0) ** 2
        + math.cos(phi1) * math.cos(phi2) * math.sin(dlambda / 2.0) ** 2
    )
    c = 2.0 * math.atan2(math.sqrt(a), math.sqrt(max(0.0, 1.0 - a)))
    return EARTH_RADIUS_MILES * c


def _build_vertices_from_osrm_route(
    raw_route: dict[str, Any],
    origin: LocationResult,
    destination: LocationResult,
) -> tuple[list[RouteVertex], float, float, str] | None:
    """Validate an OSRM route object and build cumulative distance/duration vertices."""
    geom = raw_route.get("geometry") or {}
    coords = geom.get("coordinates")
    legs = raw_route.get("legs") or []

    if not isinstance(coords, list) or len(coords) < 2:
        return None
    if not isinstance(legs, list) or not legs:
        return None

    try:
        total_meters = float(raw_route.get("distance", 0.0))
        total_seconds = float(raw_route.get("duration", 0.0))
    except (TypeError, ValueError):
        return None

    if total_meters <= 0.0 or total_seconds <= 0.0:
        return None

    parsed_coords: list[tuple[float, float]] = []
    for pt in coords:
        if not isinstance(pt, (list, tuple)) or len(pt) < 2:
            return None
        try:
            lon_f = float(pt[0])
            lat_f = float(pt[1])
        except (TypeError, ValueError):
            return None
        if not (-90.0 <= lat_f <= 90.0 and -180.0 <= lon_f <= 180.0):
            return None
        parsed_coords.append((lat_f, lon_f))

    n_edges_expected = len(parsed_coords) - 1

    # Concatenate per-segment distance & duration annotations across all OSRM legs
    ann_distances: list[float] = []
    ann_durations: list[float] = []
    leg_summaries: list[str] = []

    for leg in legs:
        if not isinstance(leg, dict):
            continue
        summary_txt = str(leg.get("summary") or "").strip()
        if summary_txt and summary_txt not in leg_summaries:
            leg_summaries.append(summary_txt)
        ann = leg.get("annotation") or {}
        d_list = ann.get("distance")
        t_list = ann.get("duration")
        if isinstance(d_list, list) and isinstance(t_list, list) and len(d_list) == len(t_list):
            for dv, tv in zip(d_list, t_list):
                try:
                    ann_distances.append(max(0.0, float(dv)))
                    ann_durations.append(max(0.0, float(tv)))
                except (TypeError, ValueError):
                    ann_distances.append(0.0)
                    ann_durations.append(0.0)

    edge_arcs = [
        haversine_miles(
            parsed_coords[i][0],
            parsed_coords[i][1],
            parsed_coords[i + 1][0],
            parsed_coords[i + 1][1],
        )
        for i in range(n_edges_expected)
    ]

    if len(ann_distances) == n_edges_expected and sum(ann_distances) > 0.0:
        edge_miles = [d / METERS_PER_MILE for d in ann_distances]
        edge_seconds = list(ann_durations)
    else:
        # Fallback within-route proportional distribution only if annotation counts mismatch
        total_arc = sum(edge_arcs)
        total_mi = total_meters / METERS_PER_MILE
        edge_miles = [
            (total_mi * (a / total_arc)) if total_arc > 0.0 else (total_mi / n_edges_expected)
            for a in edge_arcs
        ]
        edge_seconds = [
            (total_seconds * (a / total_arc)) if total_arc > 0.0 else (total_seconds / n_edges_expected)
            for a in edge_arcs
        ]

    # Normalize edge totals to OSRM route totals
    raw_mi = sum(edge_miles)
    raw_sec = sum(edge_seconds)
    target_mi = total_meters / METERS_PER_MILE
    if raw_mi > 0.0:
        scale_mi = target_mi / raw_mi
        edge_miles = [m * scale_mi for m in edge_miles]
    if raw_sec > 0.0:
        scale_sec = total_seconds / raw_sec
        edge_seconds = [s * scale_sec for s in edge_seconds]

    vertices: list[RouteVertex] = [
        RouteVertex(
            lat=parsed_coords[0][0],
            lon=parsed_coords[0][1],
            cumulative_miles=0.0,
            cumulative_seconds=0.0,
        )
    ]
    cum_mi = 0.0
    cum_sec = 0.0
    for i in range(n_edges_expected):
        cum_mi += edge_miles[i]
        cum_sec += edge_seconds[i]
        vertices.append(
            RouteVertex(
                lat=parsed_coords[i + 1][0],
                lon=parsed_coords[i + 1][1],
                cumulative_miles=cum_mi,
                cumulative_seconds=cum_sec,
            )
        )

    start_snap = haversine_miles(origin.lat, origin.lon, vertices[0].lat, vertices[0].lon)
    end_snap = haversine_miles(destination.lat, destination.lon, vertices[-1].lat, vertices[-1].lon)
    if start_snap > MAX_ENDPOINT_SNAP_MILES or end_snap > MAX_ENDPOINT_SNAP_MILES:
        return None

    via_label = " · ".join(leg_summaries[:2]) if leg_summaries else "Highway Corridor"
    return vertices, cum_mi, cum_sec, via_label


def _sample_signature(vertices: list[RouteVertex], samples: int = 24) -> list[tuple[float, float]]:
    if len(vertices) <= samples:
        return [(v.lat, v.lon) for v in vertices]
    step = (len(vertices) - 1) / (samples - 1)
    return [(vertices[round(i * step)].lat, vertices[round(i * step)].lon) for i in range(samples)]


def _is_similar_route(candidate: RouteOption, existing: list[RouteOption]) -> bool:
    cand_sig = _sample_signature(candidate.vertices)
    threshold_mi = max(1.0, candidate.total_miles * 0.015)
    for other in existing:
        other_sig = _sample_signature(other.vertices)
        close_pts = sum(
            1
            for clat, clon in cand_sig
            if min(haversine_miles(clat, clon, olat, olon) for olat, olon in other_sig)
            <= threshold_mi
        )
        if close_pts / len(cand_sig) >= 0.88:
            return True
    return False


def _query_osrm(coords_lon_lat: list[tuple[float, float]], *, alternatives: int = 0) -> dict[str, Any]:
    coord_str = ";".join(f"{lon:.5f},{lat:.5f}" for lon, lat in coords_lon_lat)
    url = f"{settings.OSRM_BASE_URL}/route/v1/driving/{coord_str}"
    params: dict[str, Any] = {
        "alternatives": alternatives if alternatives > 0 else "false",
        "overview": "full",
        "geometries": "geojson",
        "annotations": "duration,distance",
    }
    status_code, data = request_json(
        "GET",
        url,
        params=params,
        service_name="OSRM Routing API",
        retries=1,
        allow_error_json_statuses=(400, 404),
    )
    if status_code >= 400 or not isinstance(data, dict) or data.get("code") != "Ok":
        err_msg = (data.get("message") if isinstance(data, dict) else None) or "No route found."
        raise ValidationError(f"Routing failed: {err_msg}", code="no_route_found")
    return data


def _perpendicular_waypoint(
    origin: LocationResult,
    destination: LocationResult,
    *,
    offset_fraction: float,
) -> tuple[float, float]:
    """Compute a `(lon, lat)` waypoint offset perpendicular to the origin->destination chord."""
    mid_lat = (origin.lat + destination.lat) / 2.0
    mid_lon = (origin.lon + destination.lon) / 2.0
    cos_lat = max(0.2, math.cos(math.radians(mid_lat)))

    dx = (destination.lon - origin.lon) * cos_lat
    dy = destination.lat - origin.lat
    perp_dx = -dy * offset_fraction
    perp_dy = dx * offset_fraction

    wp_lat = max(-85.0, min(85.0, mid_lat + perp_dy))
    wp_lon = ((mid_lon + (perp_dx / cos_lat) + 180.0) % 360.0) - 180.0
    return wp_lon, wp_lat


def fetch_routes(
    origin: LocationResult,
    destination: LocationResult,
) -> RouteFetchResult:
    """Fetch up to 3 distinct route options via OSRM with perpendicular-waypoint fallback."""
    cache_payload = json.dumps(
        {
            "o": [round(origin.lat, 5), round(origin.lon, 5)],
            "d": [round(destination.lat, 5), round(destination.lon, 5)],
            "base": settings.OSRM_BASE_URL,
        },
        sort_keys=True,
    )
    cache_key = "osrm_route:" + hashlib.sha256(cache_payload.encode("utf-8")).hexdigest()[:24]
    cached = cache.get(cache_key)
    if cached is not None:
        return RouteFetchResult(
            routes=[
                RouteOption(
                    route_id=r["route_id"],
                    name=r["name"],
                    total_miles=r["total_miles"],
                    total_seconds=r["total_seconds"],
                    vertices=[RouteVertex(**v) for v in r["vertices"]],
                    is_truck_aware=r["is_truck_aware"],
                )
                for r in cached["routes"]
            ],
            requested_count=cached["requested_count"],
            is_truck_aware=cached["is_truck_aware"],
            route_notice=cached["route_notice"],
        )

    primary_data = _query_osrm(
        [(origin.lon, origin.lat), (destination.lon, destination.lat)],
        alternatives=2,
    )
    raw_candidates: list[dict[str, Any]] = list(primary_data.get("routes") or [])

    routes: list[RouteOption] = []
    labels = ("Route A", "Route B", "Route C")

    def _try_add(raw_rt: dict[str, Any], suffix: str = "") -> None:
        parsed = _build_vertices_from_osrm_route(raw_rt, origin, destination)
        if parsed is None:
            return
        vertices, total_miles, total_seconds, via_label = parsed
        idx = len(routes)
        name_core = via_label if not suffix else f"{via_label} · {suffix}"
        candidate = RouteOption(
            route_id=f"route_{idx + 1}",
            name=f"{labels[idx]} ({name_core})" if idx < len(labels) else f"Route {idx + 1}",
            total_miles=total_miles,
            total_seconds=total_seconds,
            vertices=vertices,
            is_truck_aware=False,
        )
        if not _is_similar_route(candidate, routes):
            routes.append(candidate)

    for raw_rt in raw_candidates:
        if len(routes) >= 3:
            break
        if isinstance(raw_rt, dict):
            _try_add(raw_rt)

    # Perpendicular-waypoint fallback to generate up to 3 distinct route options
    if len(routes) < 3:
        for frac, tag in (
            (0.14, "North/East Alt"),
            (-0.14, "South/West Alt"),
            (0.24, "Wide Alt A"),
            (-0.24, "Wide Alt B"),
        ):
            if len(routes) >= 3:
                break
            wp_lon, wp_lat = _perpendicular_waypoint(origin, destination, offset_fraction=frac)
            try:
                wp_data = _query_osrm(
                    [
                        (origin.lon, origin.lat),
                        (wp_lon, wp_lat),
                        (destination.lon, destination.lat),
                    ],
                    alternatives=0,
                )
            except ValidationError:
                continue
            except UpstreamAPIError:
                continue
            for raw_rt in wp_data.get("routes") or []:
                if isinstance(raw_rt, dict):
                    _try_add(raw_rt, suffix=tag)
                    if len(routes) >= 3:
                        break

    if not routes:
        raise UpstreamAPIError(
            "OSRM returned route data, but no valid route geometries passed validation.",
            status_code=502,
            code="invalid_route_geometry",
        )

    notice = (
        "Routes use OSRM driving geometry; verify low-bridge clearances and truck weight restrictions before dispatch."
    )
    if len(routes) < 3:
        notice = (
            f"Only {len(routes)} distinct route options could be generated for this corridor. "
            + notice
        )

    result = RouteFetchResult(
        routes=routes,
        requested_count=3,
        is_truck_aware=False,
        route_notice=notice,
    )

    cache.set(
        cache_key,
        {
            "routes": [
                {
                    "route_id": r.route_id,
                    "name": r.name,
                    "total_miles": r.total_miles,
                    "total_seconds": r.total_seconds,
                    "vertices": [
                        {
                            "lat": v.lat,
                            "lon": v.lon,
                            "cumulative_miles": v.cumulative_miles,
                            "cumulative_seconds": v.cumulative_seconds,
                        }
                        for v in r.vertices
                    ],
                    "is_truck_aware": r.is_truck_aware,
                }
                for r in routes
            ],
            "requested_count": result.requested_count,
            "is_truck_aware": result.is_truck_aware,
            "route_notice": result.route_notice,
        },
        timeout=settings.ROUTE_CACHE_TTL,
    )
    return result
