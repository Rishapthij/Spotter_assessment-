"""Pure-Python route recommendation engine with safety, coverage, and lexicographic ranking."""

from __future__ import annotations

from typing import Any

from django.conf import settings

from routing.engine.risk import RouteRiskSummary


def _format_duration(seconds: float) -> str:
    mins = int(round(seconds / 60.0))
    hrs, rem_mins = divmod(mins, 60)
    return f"{hrs}h {rem_mins:02d}m" if hrs else f"{rem_mins}m"


def _assessment_sort_key(route: RouteRiskSummary) -> tuple[float, float, float, float]:
    """Exact assessment lexicographic priority:
    1. Fewest Severe miles
    2. Fewest High miles
    3. Lowest average risk
    4. Shortest travel time
    """
    return (
        route.severe_miles,
        route.high_miles,
        route.average_risk if route.average_risk is not None else float("inf"),
        route.total_seconds,
    )


def recommend_routes(
    summaries: list[RouteRiskSummary],
    *,
    min_coverage_pct: float | None = None,
) -> tuple[list[RouteRiskSummary], dict[str, Any]]:
    """Rank routes per assessment criteria with No Travel and weather-coverage eligibility gates."""
    if not summaries:
        return [], {
            "has_verified_safe_route": False,
            "is_fully_verified_safe": False,
            "recommended_route_id": None,
            "eligibility_status": "no_routes",
            "reason": "No routes available to evaluate.",
            "warning": "No routes available to evaluate.",
        }

    threshold_pct = (
        float(settings.MIN_WEATHER_COVERAGE_PCT)
        if min_coverage_pct is None
        else float(min_coverage_pct)
    )

    eligible = [r for r in summaries if r.is_eligible]
    ineligible = [r for r in summaries if not r.is_eligible]

    if eligible:
        ranked_eligible = sorted(eligible, key=_assessment_sort_key)
        ranked_ineligible = sorted(
            ineligible,
            key=lambda r: (
                0 if r.is_no_travel_free else 1,
                r.no_travel_miles,
                *_assessment_sort_key(r),
            ),
        )
        ordered = ranked_eligible + ranked_ineligible
        winner = ranked_eligible[0]
        is_fully_verified = winner.is_fully_verified_weather

        avg_str = f"{winner.average_risk:.2f}" if winner.average_risk is not None else "N/A"
        reason = (
            f"{winner.name} is recommended: {winner.severe_miles:.1f} Severe mi, "
            f"{winner.high_miles:.1f} High mi, average risk {avg_str}, "
            f"travel time {_format_duration(winner.total_seconds)}, "
            f"weather coverage {winner.weather_coverage_pct:.1f}%."
        )
        warning: str | None = None
        if not is_fully_verified:
            warning = (
                f"Partial weather coverage ({winner.weather_coverage_pct:.1f}%): "
                f"{winner.unavailable_miles:.1f} mi (or destination) lack forecast coverage "
                "and cannot be treated as fully verified safe."
            )

        return ordered, {
            "has_verified_safe_route": True,
            "is_fully_verified_safe": is_fully_verified,
            "recommended_route_id": winner.route_id,
            "eligibility_status": (
                "verified_safe" if is_fully_verified else "partial_coverage_recommended"
            ),
            "min_weather_coverage_pct": threshold_pct,
            "reason": reason,
            "warning": warning,
        }

    ordered = sorted(
        summaries,
        key=lambda r: (
            0 if r.is_no_travel_free else 1,
            r.no_travel_miles,
            *_assessment_sort_key(r),
        ),
    )
    all_blocked_by_no_travel = all(not r.is_no_travel_free for r in summaries)
    any_blocked_by_no_travel = any(not r.is_no_travel_free for r in summaries)
    any_insufficient_cov = any(not r.has_sufficient_coverage for r in summaries)

    if all_blocked_by_no_travel:
        status = "no_safe_route"
        warning = (
            "NO SAFE ROUTE AVAILABLE: Every route option contains No Travel weather "
            "or load-weight hazards. Do not dispatch until conditions improve."
        )
        reason = "All route options are unsafe due to No Travel segments or destination endpoint hazards."
    elif any_insufficient_cov and not any_blocked_by_no_travel:
        status = "insufficient_weather_coverage"
        warning = (
            f"INSUFFICIENT WEATHER COVERAGE — CANNOT VERIFY SAFEST ROUTE: "
            f"No route meets the minimum {threshold_pct:.0f}% weather coverage policy."
        )
        reason = (
            f"All routes have less than {threshold_pct:.0f}% weather forecast coverage; "
            "unavailable weather cannot be treated as Low Risk."
        )
    else:
        status = "no_eligible_route"
        warning = (
            "NO SAFE ROUTE AVAILABLE: Remaining routes are blocked by No Travel hazards "
            f"or lack the minimum {threshold_pct:.0f}% weather coverage required to verify safety."
        )
        reason = "No route satisfies both No Travel safety and minimum weather coverage requirements."

    return ordered, {
        "has_verified_safe_route": False,
        "is_fully_verified_safe": False,
        "recommended_route_id": None,
        "eligibility_status": status,
        "min_weather_coverage_pct": threshold_pct,
        "reason": reason,
        "warning": warning,
    }
