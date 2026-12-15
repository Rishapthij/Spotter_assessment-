"""Django API views for location suggestions, health checks, and weather-aware routing."""

from __future__ import annotations

import json
from datetime import timedelta
from typing import Any

from django.conf import settings
from django.http import HttpRequest, JsonResponse
from django.views.decorators.csrf import csrf_exempt
from django.views.decorators.http import require_GET, require_POST

from routing.engine.recommendation import recommend_routes
from routing.engine.risk import evaluate_checkpoint, summarize_route_risk
from routing.exceptions import RoutingServiceError, ValidationError
from routing.services.checkpoints import sample_checkpoints
from routing.services.geocoding import autocomplete_location, geocode_location
from routing.services.heatmap import build_corridor_heatmap, sample_corridor_grid
from routing.services.routing import fetch_routes, haversine_miles
from routing.services.weather import (
    compute_needed_forecast_days,
    fetch_hourly_weather_batch,
    validate_departure_window,
)
from routing.validators import resolve_departure_datetime, validate_analyze_payload


def _error_response(exc: RoutingServiceError) -> JsonResponse:
    return JsonResponse(
        {"error": {"code": exc.code, "message": exc.message}},
        status=exc.status_code,
    )


@require_GET
def health_view(request: HttpRequest) -> JsonResponse:
    return JsonResponse(
        {
            "status": "ok",
            "service": "spotter-weather-truck-router",
            "providers": {
                "osrm": settings.OSRM_BASE_URL,
                "open_meteo_geocoding": settings.OPEN_METEO_GEO_BASE_URL,
                "nominatim": settings.NOMINATIM_BASE_URL,
                "open_meteo_forecast": settings.OPEN_METEO_BASE_URL,
                "met_no_fallback": settings.MET_NO_BASE_URL if settings.WEATHER_ENABLE_MET_FALLBACK else None,
            },
            "policies": {
                "min_weather_coverage_pct": settings.MIN_WEATHER_COVERAGE_PCT,
            },
        }
    )


@require_GET
def suggest_locations_view(request: HttpRequest) -> JsonResponse:
    query = request.GET.get("q", "")
    try:
        results = autocomplete_location(query, limit=6)
    except RoutingServiceError as exc:
        return _error_response(exc)
    return JsonResponse({"results": [r.to_dict() for r in results]})


@csrf_exempt
@require_POST
def analyze_routes_view(request: HttpRequest) -> JsonResponse:
    try:
        try:
            body = json.loads(request.body.decode("utf-8") or "{}")
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise ValidationError("Invalid JSON request body.") from exc

        params = validate_analyze_payload(body)

        origin_loc = geocode_location(params.origin, field_name="origin")
        dest_loc = geocode_location(params.destination, field_name="destination")

        if haversine_miles(origin_loc.lat, origin_loc.lon, dest_loc.lat, dest_loc.lon) < 0.5:
            raise ValidationError(
                "Origin and destination resolve to the same location (< 0.5 miles apart).",
                code="identical_locations",
            )

        departure_dt_utc = resolve_departure_datetime(
            params.departure_raw,
            origin_timezone_name=origin_loc.timezone_name,
        )
        past_days = validate_departure_window(departure_dt_utc)

        route_result = fetch_routes(origin_loc, dest_loc)

        route_checkpoints = [
            sample_checkpoints(route, params.interval_miles, departure_dt_utc)
            for route in route_result.routes
        ]
        heatmap_grid = sample_corridor_grid(route_result.routes)

        coord_to_idx: dict[tuple[float, float], int] = {}
        combined_coords: list[tuple[float, float]] = []

        for cps in route_checkpoints:
            for cp in cps:
                key = (round(cp.lat, 4), round(cp.lon, 4))
                if key not in coord_to_idx:
                    coord_to_idx[key] = len(combined_coords)
                    combined_coords.append((cp.lat, cp.lon))

        heatmap_indices: list[int] = []
        for hlat, hlon in heatmap_grid:
            key = (round(hlat, 4), round(hlon, 4))
            if key not in coord_to_idx:
                coord_to_idx[key] = len(combined_coords)
                combined_coords.append((hlat, hlon))
            heatmap_indices.append(coord_to_idx[key])

        max_cp_eta = max(
            (cp.eta_utc for cps in route_checkpoints for cp in cps),
            default=departure_dt_utc,
        )
        heatmap_end_utc = departure_dt_utc + timedelta(hours=48)
        forecast_days = compute_needed_forecast_days(max(max_cp_eta, heatmap_end_utc))

        series_list = fetch_hourly_weather_batch(
            combined_coords,
            past_days=past_days,
            forecast_days=forecast_days,
        )
        used_providers = sorted({s.provider for s in series_list})

        summaries = []
        for route, cps in zip(route_result.routes, route_checkpoints):
            evaluated = []
            for cp in cps:
                c_idx = coord_to_idx[(round(cp.lat, 4), round(cp.lon, 4))]
                obs = series_list[c_idx].sample_at(cp.eta_utc)
                evaluated.append(evaluate_checkpoint(cp, obs, params.load_weight_lb))
            summaries.append(summarize_route_risk(route, evaluated))

        ordered_routes, recommendation = recommend_routes(summaries)

        heatmap_series = [series_list[i] for i in heatmap_indices]
        heatmap = build_corridor_heatmap(
            route_result.routes,
            departure_dt_utc,
            params.load_weight_lb,
            past_days=past_days,
            forecast_days=forecast_days,
            prefetched_grid=(heatmap_grid, heatmap_series),
        )

        weather_notice = None
        if "met_no" in used_providers:
            weather_notice = (
                "Open-Meteo rate limit reached; live forecasts were served via MET Norway fallback."
            )

        serialized_routes: list[dict[str, Any]] = []
        for rank_idx, r in enumerate(ordered_routes, start=1):
            serialized_routes.append(
                {
                    "rank": rank_idx,
                    "route_id": r.route_id,
                    "name": r.name,
                    "is_recommended": r.route_id == recommendation["recommended_route_id"],
                    "is_truck_aware": r.is_truck_aware,
                    "is_eligible": r.is_eligible,
                    "eligibility_reasons": r.eligibility_reasons,
                    "is_no_travel_free": r.is_no_travel_free,
                    "has_sufficient_coverage": r.has_sufficient_coverage,
                    "is_fully_verified_weather": r.is_fully_verified_weather,
                    "total_miles": r.total_miles,
                    "total_seconds": r.total_seconds,
                    "weather_coverage_pct": r.weather_coverage_pct,
                    "covered_miles": r.covered_miles,
                    "average_risk": r.average_risk,
                    "max_risk": r.max_risk,
                    "risk_miles": {
                        "low": r.low_miles,
                        "moderate": r.moderate_miles,
                        "high": r.high_miles,
                        "severe": r.severe_miles,
                        "no_travel": r.no_travel_miles,
                        "unavailable": r.unavailable_miles,
                    },
                    "endpoint_hazards": {
                        "origin_risk": r.origin_risk,
                        "destination_risk": r.destination_risk,
                        "destination_no_travel": r.destination_no_travel,
                        "destination_unavailable": r.destination_unavailable,
                        "destination_segment_miles": 0.0,
                        "note": (
                            "Destination endpoint contributes 0.0 segment miles; "
                            "No Travel at destination disqualifies the route."
                        ),
                    },
                    "checkpoints": [cp.to_dict() for cp in r.checkpoints],
                    "geometry": {
                        "type": "LineString",
                        "coordinates": r.geometry,
                    },
                }
            )

        return JsonResponse(
            {
                "origin": origin_loc.to_dict(),
                "destination": dest_loc.to_dict(),
                "request_params": {
                    "departure_time_utc": departure_dt_utc.isoformat(),
                    "origin_timezone": origin_loc.timezone_name,
                    "load_weight_lb": params.load_weight_lb,
                    "interval_miles": params.interval_miles,
                },
                "is_truck_aware": route_result.is_truck_aware,
                "route_notice": route_result.route_notice,
                "weather_notice": weather_notice,
                "recommendation": recommendation,
                "routes": serialized_routes,
                "heatmap": heatmap,
            }
        )

    except RoutingServiceError as exc:
        return _error_response(exc)
