"""Django API views for location suggestions, health checks, and weather-aware routing."""

from __future__ import annotations

import json
from dataclasses import replace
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
            "service": "routecast",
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
        max_shifted_eta = max_cp_eta + timedelta(hours=12)
        heatmap_end_utc = departure_dt_utc + timedelta(hours=48)
        forecast_days = compute_needed_forecast_days(max(max_shifted_eta, heatmap_end_utc))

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

        departure_window_advisor = _compute_departure_window_advisor(
            routes=route_result.routes,
            route_checkpoints=route_checkpoints,
            coord_to_idx=coord_to_idx,
            series_list=series_list,
            load_weight_lb=params.load_weight_lb,
            departure_dt_utc=departure_dt_utc,
            baseline_best=ordered_routes[0],
            baseline_has_safe=bool(recommendation.get("has_verified_safe_route")),
        )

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
                "departure_window_advisor": departure_window_advisor,
                "routes": serialized_routes,
                "heatmap": heatmap,
            }
        )

    except RoutingServiceError as exc:
        return _error_response(exc)


def _compute_departure_window_advisor(
    *,
    routes: list[Any],
    route_checkpoints: list[list[Any]],
    coord_to_idx: dict[tuple[float, float], int],
    series_list: list[Any],
    load_weight_lb: float,
    departure_dt_utc: Any,
    baseline_best: Any,
    baseline_has_safe: bool,
) -> dict[str, Any]:
    """Evaluate +2h, +4h, +6h, and +12h departure shifts in-memory using prefetched series."""
    shifts = (2, 4, 6, 12)
    base_avg = baseline_best.average_risk if baseline_best.average_risk is not None else 999.0

    best_candidate: tuple[tuple[Any, ...], int, Any, bool] | None = None

    for shift_h in shifts:
        delta = timedelta(hours=shift_h)
        shifted_summaries = []
        for route, cps in zip(routes, route_checkpoints):
            evaluated = []
            for cp in cps:
                shifted_eta = cp.eta_utc + delta
                shifted_cp = replace(cp, eta_utc=shifted_eta, eta_iso=shifted_eta.isoformat())
                c_idx = coord_to_idx[(round(cp.lat, 4), round(cp.lon, 4))]
                obs = series_list[c_idx].sample_at(shifted_eta)
                evaluated.append(evaluate_checkpoint(shifted_cp, obs, load_weight_lb))
            shifted_summaries.append(summarize_route_risk(route, evaluated))

        shifted_ordered, shifted_rec = recommend_routes(shifted_summaries)
        cand = shifted_ordered[0]
        cand_has_safe = bool(shifted_rec.get("has_verified_safe_route"))

        if baseline_best.has_sufficient_coverage and not cand.has_sufficient_coverage:
            continue
        if not baseline_best.destination_unavailable and cand.destination_unavailable:
            continue

        cand_avg = cand.average_risk if cand.average_risk is not None else 999.0
        unlocks_safe = cand_has_safe and not baseline_has_safe
        cuts_no_travel = cand.no_travel_miles < baseline_best.no_travel_miles - 0.49
        same_no_travel = abs(cand.no_travel_miles - baseline_best.no_travel_miles) <= 0.49
        cuts_severe = same_no_travel and (cand.severe_miles < baseline_best.severe_miles - 0.49)
        same_severe = same_no_travel and abs(cand.severe_miles - baseline_best.severe_miles) <= 0.49
        cuts_high = same_severe and (cand.high_miles < baseline_best.high_miles - 0.49)
        same_high = same_severe and abs(cand.high_miles - baseline_best.high_miles) <= 0.49
        cuts_avg_risk = same_high and (cand_avg < base_avg - 0.15)

        if not (unlocks_safe or cuts_no_travel or cuts_severe or cuts_high or cuts_avg_risk):
            continue

        rank_key = (
            not cand_has_safe,
            round(cand.no_travel_miles, 1),
            round(cand.severe_miles, 1),
            round(cand.high_miles, 1),
            round(cand_avg, 3),
            shift_h,
        )
        if best_candidate is None or rank_key < best_candidate[0]:
            best_candidate = (rank_key, shift_h, cand, cand_has_safe)

    if best_candidate is None:
        return {
            "has_better_window": False,
            "checked_shifts_hours": list(shifts),
            "baseline_eligible": baseline_has_safe,
            "baseline_no_travel_miles": round(baseline_best.no_travel_miles, 1),
            "baseline_severe_miles": round(baseline_best.severe_miles, 1),
            "baseline_high_miles": round(baseline_best.high_miles, 1),
            "baseline_average_risk": baseline_best.average_risk,
            "summary": "Current departure is optimal across +2h to +12h full-journey windows.",
        }

    _, best_shift_h, best_route, best_has_safe = best_candidate
    suggested_utc = departure_dt_utc + timedelta(hours=best_shift_h)
    becomes_eligible = best_has_safe and not baseline_has_safe
    sev_red = round(max(0.0, baseline_best.severe_miles - best_route.severe_miles), 1)
    high_red = round(max(0.0, baseline_best.high_miles - best_route.high_miles), 1)
    no_trv_red = round(max(0.0, baseline_best.no_travel_miles - best_route.no_travel_miles), 1)

    if becomes_eligible:
        short_name = best_route.name.split("(")[0].strip()
        summary = f"Wait +{best_shift_h}h: clears No Travel hazards ({short_name})"
    elif no_trv_red >= 0.5:
        summary = (
            f"Wait +{best_shift_h}h: cuts No Travel miles "
            f"{baseline_best.no_travel_miles:.1f} mi -> {best_route.no_travel_miles:.1f} mi"
        )
    elif sev_red >= 0.5:
        summary = (
            f"Wait +{best_shift_h}h: cuts Severe miles "
            f"{baseline_best.severe_miles:.1f} mi -> {best_route.severe_miles:.1f} mi"
        )
    elif high_red >= 0.5:
        summary = (
            f"Wait +{best_shift_h}h: cuts High-risk miles "
            f"{baseline_best.high_miles:.1f} mi -> {best_route.high_miles:.1f} mi"
        )
    else:
        summary = (
            f"Wait +{best_shift_h}h: lowers average risk "
            f"{base_avg:.2f} -> {best_route.average_risk:.2f}"
        )

    return {
        "has_better_window": True,
        "shift_hours": best_shift_h,
        "suggested_departure_utc": suggested_utc.isoformat(),
        "recommended_route_id": best_route.route_id,
        "recommended_route_name": best_route.name,
        "baseline_eligible": baseline_has_safe,
        "suggested_eligible": best_has_safe,
        "becomes_eligible": becomes_eligible,
        "baseline_no_travel_miles": round(baseline_best.no_travel_miles, 1),
        "suggested_no_travel_miles": round(best_route.no_travel_miles, 1),
        "baseline_severe_miles": round(baseline_best.severe_miles, 1),
        "suggested_severe_miles": round(best_route.severe_miles, 1),
        "baseline_high_miles": round(baseline_best.high_miles, 1),
        "suggested_high_miles": round(best_route.high_miles, 1),
        "hazard_reduction_miles": {
            "no_travel": no_trv_red,
            "severe": sev_red,
            "high": high_red,
            "total_severe_and_high": round(sev_red + high_red, 1),
        },
        "baseline_average_risk": baseline_best.average_risk,
        "suggested_average_risk": best_route.average_risk,
        "summary": summary,
    }
