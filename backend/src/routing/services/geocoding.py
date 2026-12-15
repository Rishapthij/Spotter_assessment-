"""Geocoding and location autocomplete via Open-Meteo Geocoding API with Nominatim fallback."""

from __future__ import annotations

import hashlib
import math
import re
import threading
import time
from dataclasses import asdict, dataclass
from typing import Any

from django.conf import settings
from django.core.cache import cache

from routing.exceptions import UpstreamAPIError, ValidationError
from routing.services.http_client import request_json

_COORD_PAIR_RE = re.compile(r"^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$")
_NOMINATIM_LOCK = threading.Lock()
_LAST_NOMINATIM_TS = 0.0


@dataclass(frozen=True)
class LocationResult:
    lat: float
    lon: float
    display_name: str
    timezone_name: str | None = None
    city: str | None = None
    state: str | None = None
    country: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def _validate_coords(lat: Any, lon: Any) -> tuple[float, float]:
    try:
        lat_f = float(lat)
        lon_f = float(lon)
    except (TypeError, ValueError) as exc:
        raise ValidationError("Location coordinates must be numeric.") from exc

    if not (math.isfinite(lat_f) and math.isfinite(lon_f)):
        raise ValidationError("Location coordinates must be finite numbers.")
    if not (-90.0 <= lat_f <= 90.0) or not (-180.0 <= lon_f <= 180.0):
        raise ValidationError("Location coordinates are out of valid latitude/longitude bounds.")
    return lat_f, lon_f


def _cache_key(prefix: str, text: str) -> str:
    digest = hashlib.sha256(text.strip().lower().encode("utf-8")).hexdigest()[:24]
    return f"geo:{prefix}:{digest}"


def _format_open_meteo_item(item: dict[str, Any]) -> LocationResult | None:
    try:
        lat_f = float(item.get("latitude"))
        lon_f = float(item.get("longitude"))
    except (TypeError, ValueError):
        return None
    if not (math.isfinite(lat_f) and math.isfinite(lon_f)):
        return None
    if not (-90.0 <= lat_f <= 90.0) or not (-180.0 <= lon_f <= 180.0):
        return None

    name = item.get("name")
    admin1 = item.get("admin1")
    country = item.get("country")
    tz_name = item.get("timezone") if isinstance(item.get("timezone"), str) else None

    parts: list[str] = []
    for part in (name, admin1, country):
        if part and isinstance(part, str) and part not in parts:
            parts.append(part)

    display_name = ", ".join(parts) if parts else f"{lat_f:.4f}, {lon_f:.4f}"
    return LocationResult(
        lat=lat_f,
        lon=lon_f,
        display_name=display_name,
        timezone_name=tz_name,
        city=name if isinstance(name, str) else None,
        state=admin1 if isinstance(admin1, str) else None,
        country=country if isinstance(country, str) else None,
    )


def _format_nominatim_item(item: dict[str, Any]) -> LocationResult | None:
    try:
        lat_f = float(item.get("lat"))
        lon_f = float(item.get("lon"))
    except (TypeError, ValueError):
        return None
    if not (math.isfinite(lat_f) and math.isfinite(lon_f)):
        return None
    if not (-90.0 <= lat_f <= 90.0) or not (-180.0 <= lon_f <= 180.0):
        return None

    display_name = str(item.get("display_name") or "").strip() or f"{lat_f:.4f}, {lon_f:.4f}"
    address = item.get("address") or {}
    return LocationResult(
        lat=lat_f,
        lon=lon_f,
        display_name=display_name,
        timezone_name=None,
        city=address.get("city") or address.get("town") or address.get("village"),
        state=address.get("state"),
        country=address.get("country"),
    )


def _query_open_meteo_geo(query: str, limit: int) -> list[LocationResult]:
    url = f"{settings.OPEN_METEO_GEO_BASE_URL}/v1/search"
    _, data = request_json(
        "GET",
        url,
        params={"name": query, "count": limit, "language": "en", "format": "json"},
        service_name="Open-Meteo Geocoder",
    )
    if not isinstance(data, dict):
        raise UpstreamAPIError(
            "Open-Meteo Geocoder returned an unexpected response structure.",
            status_code=502,
            code="invalid_geocoding_response",
        )
    raw_results = data.get("results") or []
    if not isinstance(raw_results, list):
        raise UpstreamAPIError(
            "Open-Meteo Geocoder returned invalid results list.",
            status_code=502,
            code="invalid_geocoding_response",
        )

    results: list[LocationResult] = []
    seen: set[tuple[float, float, str]] = set()
    for item in raw_results:
        if not isinstance(item, dict):
            continue
        parsed = _format_open_meteo_item(item)
        if parsed is None:
            continue
        dedup_key = (round(parsed.lat, 4), round(parsed.lon, 4), parsed.display_name)
        if dedup_key in seen:
            continue
        seen.add(dedup_key)
        results.append(parsed)
    return results


def _query_nominatim(query: str, limit: int) -> list[LocationResult]:
    """Query Nominatim while respecting the strict 1 request/second rate limit."""
    global _LAST_NOMINATIM_TS
    with _NOMINATIM_LOCK:
        elapsed = time.monotonic() - _LAST_NOMINATIM_TS
        if elapsed < 1.0:
            time.sleep(1.0 - elapsed)
        url = f"{settings.NOMINATIM_BASE_URL}/search"
        try:
            _, data = request_json(
                "GET",
                url,
                params={"q": query, "format": "jsonv2", "limit": limit, "addressdetails": 1},
                service_name="Nominatim Geocoder",
                retries=1,
            )
        finally:
            _LAST_NOMINATIM_TS = time.monotonic()

    if not isinstance(data, list):
        raise UpstreamAPIError(
            "Nominatim Geocoder returned an unexpected response structure.",
            status_code=502,
            code="invalid_geocoding_response",
        )
    results: list[LocationResult] = []
    for item in data:
        if not isinstance(item, dict):
            continue
        parsed = _format_nominatim_item(item)
        if parsed is not None:
            results.append(parsed)
    return results


def autocomplete_location(query: str, limit: int = 6) -> list[LocationResult]:
    """Return cached location suggestions from Open-Meteo Geocoding (Nominatim fallback)."""
    cleaned = (query or "").strip()
    if len(cleaned) < 2:
        raise ValidationError("Search query must be at least 2 characters.")

    key = _cache_key("ac", f"{limit}:{cleaned}")
    cached = cache.get(key)
    if cached is not None:
        return [LocationResult(**item) for item in cached]

    results: list[LocationResult] = []
    try:
        results = _query_open_meteo_geo(cleaned, limit=limit)
    except UpstreamAPIError:
        results = _query_nominatim(cleaned, limit=limit)

    if not results:
        try:
            results = _query_nominatim(cleaned, limit=limit)
        except UpstreamAPIError:
            pass

    cache.set(key, [r.to_dict() for r in results], timeout=settings.GEOCODE_CACHE_TTL)
    return results


def geocode_location(value: Any, *, field_name: str = "location") -> LocationResult:
    """Resolve a user-supplied location string or coordinate dict into a validated LocationResult."""
    if isinstance(value, dict):
        if "lat" in value and "lon" in value:
            lat_f, lon_f = _validate_coords(value["lat"], value["lon"])
            display_name = str(
                value.get("display_name") or value.get("label") or f"{lat_f:.4f}, {lon_f:.4f}"
            ).strip()
            tz = value.get("timezone_name") if isinstance(value.get("timezone_name"), str) else None
            return LocationResult(
                lat=lat_f,
                lon=lon_f,
                display_name=display_name,
                timezone_name=tz,
                city=value.get("city"),
                state=value.get("state"),
                country=value.get("country"),
            )
        text = str(value.get("query") or value.get("display_name") or "").strip()
    elif isinstance(value, str):
        text = value.strip()
    else:
        raise ValidationError(f"Invalid {field_name} format.")

    if not text:
        raise ValidationError(f"{field_name.capitalize()} is required.")

    match = _COORD_PAIR_RE.match(text)
    if match:
        lat_f, lon_f = _validate_coords(match.group(1), match.group(2))
        return LocationResult(
            lat=lat_f,
            lon=lon_f,
            display_name=f"{lat_f:.4f}, {lon_f:.4f}",
        )

    key = _cache_key("resolve", text)
    cached = cache.get(key)
    if cached is not None:
        return LocationResult(**cached)

    geo_err: UpstreamAPIError | None = None
    results: list[LocationResult] = []
    try:
        results = _query_open_meteo_geo(text, limit=3)
    except UpstreamAPIError as exc:
        geo_err = exc

    if not results:
        try:
            results = _query_nominatim(text, limit=3)
        except UpstreamAPIError as exc:
            if geo_err is not None:
                raise geo_err from exc
            raise

    if not results:
        raise ValidationError(
            f"Could not resolve {field_name} '{text}'. Please enter a valid city, address, or select a suggestion.",
            code="location_not_found",
        )

    chosen = results[0]
    cache.set(key, chosen.to_dict(), timeout=settings.GEOCODE_CACHE_TTL)
    return chosen
