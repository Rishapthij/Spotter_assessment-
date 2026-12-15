"""Request payload validation and zoneinfo DST-aware departure resolution."""

from __future__ import annotations

import math
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from routing.exceptions import ValidationError
from routing.services.checkpoints import ALLOWED_INTERVAL_MILES

MAX_CARGO_LOAD_WEIGHT_LB = 160_000.0


@dataclass(frozen=True)
class AnalyzeRequestParams:
    origin: Any
    destination: Any
    departure_raw: str
    load_weight_lb: float
    interval_miles: int


def _validate_location_input(value: Any, field_name: str) -> Any:
    if isinstance(value, str):
        cleaned = value.strip()
        if not cleaned:
            raise ValidationError(f"{field_name.capitalize()} is required.")
        return cleaned
    if isinstance(value, dict):
        if "lat" in value and "lon" in value:
            return value
        query = value.get("query") or value.get("display_name")
        if isinstance(query, str) and query.strip():
            return value
    raise ValidationError(f"{field_name.capitalize()} is required.")


def validate_departure_string(raw_value: Any) -> str:
    if not isinstance(raw_value, str) or not raw_value.strip():
        raise ValidationError("Departure date/time is required.")

    cleaned = raw_value.strip()
    test_str = cleaned[:-1] + "+00:00" if cleaned.endswith("Z") else cleaned
    try:
        datetime.fromisoformat(test_str)
    except ValueError as exc:
        raise ValidationError(
            "Invalid departure date/time format. Expected ISO-8601 datetime."
        ) from exc
    return cleaned


def resolve_departure_datetime(
    raw_value: str,
    *,
    origin_timezone_name: str | None = None,
) -> datetime:
    """Resolve an ISO-8601 departure string to UTC, applying origin `zoneinfo` DST if naive."""
    cleaned = raw_value.strip()
    if cleaned.endswith("Z"):
        cleaned = cleaned[:-1] + "+00:00"

    try:
        dt = datetime.fromisoformat(cleaned)
    except ValueError as exc:
        raise ValidationError(
            "Invalid departure date/time format. Expected ISO-8601 datetime."
        ) from exc

    if dt.tzinfo is not None:
        return dt.astimezone(timezone.utc)

    if origin_timezone_name:
        try:
            tz = ZoneInfo(origin_timezone_name)
        except ZoneInfoNotFoundError as exc:
            raise ValidationError(
                f"Unknown origin timezone '{origin_timezone_name}'. Please supply an explicit offset."
            ) from exc
        localized = dt.replace(tzinfo=tz, fold=0)
        return localized.astimezone(timezone.utc)

    raise ValidationError(
        "Departure date/time must include a timezone offset when origin timezone is unavailable."
    )


def parse_load_weight(raw_value: Any) -> float:
    if isinstance(raw_value, bool) or raw_value is None:
        raise ValidationError("Load weight (lb) is required and must be a positive number.")
    try:
        weight = float(raw_value)
    except (TypeError, ValueError) as exc:
        raise ValidationError("Load weight (lb) must be a valid number.") from exc

    if not math.isfinite(weight) or weight <= 0.0:
        raise ValidationError("Load weight (lb) must be greater than 0.")
    if weight > MAX_CARGO_LOAD_WEIGHT_LB:
        raise ValidationError(
            f"Load weight cannot exceed {int(MAX_CARGO_LOAD_WEIGHT_LB):,} lb."
        )
    return weight


def parse_interval_miles(raw_value: Any) -> int:
    if isinstance(raw_value, bool) or raw_value is None:
        raise ValidationError(
            f"Checkpoint interval must be one of {ALLOWED_INTERVAL_MILES} miles."
        )
    if isinstance(raw_value, float) and not raw_value.is_integer():
        raise ValidationError(
            f"Checkpoint interval must be an integer in {ALLOWED_INTERVAL_MILES} miles."
        )
    try:
        interval = int(raw_value)
    except (TypeError, ValueError) as exc:
        raise ValidationError(
            f"Checkpoint interval must be one of {ALLOWED_INTERVAL_MILES} miles."
        ) from exc

    if interval not in ALLOWED_INTERVAL_MILES:
        raise ValidationError(
            f"Unsupported checkpoint interval '{interval}'. Allowed values: 10, 25, 50 miles."
        )
    return interval


def validate_analyze_payload(payload: Any) -> AnalyzeRequestParams:
    if not isinstance(payload, dict):
        raise ValidationError("Request body must be a JSON object.")

    origin = _validate_location_input(payload.get("origin"), "origin")
    destination = _validate_location_input(payload.get("destination"), "destination")

    if isinstance(origin, str) and isinstance(destination, str):
        if origin.lower() == destination.lower():
            raise ValidationError("Origin and destination must be different locations.")

    departure_raw = validate_departure_string(payload.get("departure_time"))
    load_weight_lb = parse_load_weight(payload.get("load_weight"))
    interval_miles = parse_interval_miles(payload.get("interval_miles", 25))

    return AnalyzeRequestParams(
        origin=origin,
        destination=destination,
        departure_raw=departure_raw,
        load_weight_lb=load_weight_lb,
        interval_miles=interval_miles,
    )
