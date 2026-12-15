"""Hourly weather fetching via Open-Meteo with runtime unit checks, quota optimization, and MET Norway fallback."""

from __future__ import annotations

import math
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any

from django.conf import settings
from django.core.cache import cache

from routing.exceptions import UpstreamAPIError, ValidationError
from routing.services.http_client import request_json

OPEN_METEO_MAX_FORECAST_DAYS = 16
CHUNK_SIZE = 90
SPATIAL_SNAP_DEG = 0.05  # ~3 miles; matches NWP model grid and cuts redundant API points

_WIND_TO_MPH = {
    "mph": 1.0,
    "mp/h": 1.0,
    "km/h": 0.621371192,
    "m/s": 2.23693629,
    "kn": 1.15077945,
}

_PRECIP_TO_INCH = {
    "inch": 1.0,
    "in": 1.0,
    "mm": 1.0 / 25.4,
    "cm": 1.0 / 2.54,
}


@dataclass(frozen=True)
class WeatherObservation:
    status: str  # "available" | "unavailable"
    wind_mph: float | None = None
    wind_gusts_mph: float | None = None
    rain_in_hr: float | None = None
    snow_in_hr: float | None = None
    temperature_f: float | None = None
    weather_code: int | None = None
    unavailable_reason: str | None = None


@dataclass(frozen=True)
class HourlyLocationSeries:
    times: list[datetime]
    wind_mph: list[float | None]
    wind_gusts_mph: list[float | None]
    rain_in_hr: list[float | None]
    snow_in_hr: list[float | None]
    temperature_f: list[float | None]
    weather_code: list[int | None]
    provider: str = "open_meteo"

    def sample_at(self, target_utc: datetime) -> WeatherObservation:
        """Sample or linearly interpolate weather at `target_utc` without silent clamping."""
        if not self.times:
            return WeatherObservation(
                status="unavailable",
                unavailable_reason="no_forecast_series",
            )

        t_utc = target_utc.astimezone(timezone.utc)
        if t_utc < self.times[0] or t_utc > self.times[-1]:
            return WeatherObservation(
                status="unavailable",
                unavailable_reason="outside_forecast_horizon",
            )

        lo = 0
        hi = len(self.times) - 1
        while lo <= hi:
            mid = (lo + hi) // 2
            t_mid = self.times[mid]
            if t_mid == t_utc:
                return self._obs_at_index(mid)
            if t_mid < t_utc:
                lo = mid + 1
            else:
                hi = mid - 1

        idx0 = max(0, hi)
        idx1 = min(len(self.times) - 1, lo)
        if idx0 == idx1:
            return self._obs_at_index(idx0)

        span = (self.times[idx1] - self.times[idx0]).total_seconds()
        if span > 6.5 * 3600.0:
            return WeatherObservation(
                status="unavailable",
                unavailable_reason="incomplete_forecast_data",
            )

        obs0 = self._obs_at_index(idx0)
        obs1 = self._obs_at_index(idx1)
        if obs0.status != "available" or obs1.status != "available":
            return WeatherObservation(
                status="unavailable",
                unavailable_reason="incomplete_forecast_data",
            )

        alpha = ((t_utc - self.times[idx0]).total_seconds() / span) if span > 0 else 0.0

        def lerp(a: float | None, b: float | None) -> float | None:
            if a is None or b is None:
                return None
            return round(a + alpha * (b - a), 3)

        return WeatherObservation(
            status="available",
            wind_mph=lerp(obs0.wind_mph, obs1.wind_mph),
            wind_gusts_mph=lerp(obs0.wind_gusts_mph, obs1.wind_gusts_mph),
            rain_in_hr=lerp(obs0.rain_in_hr, obs1.rain_in_hr),
            snow_in_hr=lerp(obs0.snow_in_hr, obs1.snow_in_hr),
            temperature_f=lerp(obs0.temperature_f, obs1.temperature_f),
            weather_code=obs0.weather_code if alpha < 0.5 else obs1.weather_code,
        )

    def _obs_at_index(self, idx: int) -> WeatherObservation:
        wind = self.wind_mph[idx]
        rain = self.rain_in_hr[idx]
        snow = self.snow_in_hr[idx]
        if wind is None or rain is None or snow is None:
            return WeatherObservation(
                status="unavailable",
                unavailable_reason="incomplete_forecast_data",
            )
        return WeatherObservation(
            status="available",
            wind_mph=round(wind, 3),
            wind_gusts_mph=(
                round(self.wind_gusts_mph[idx], 3)
                if self.wind_gusts_mph[idx] is not None
                else None
            ),
            rain_in_hr=round(max(0.0, rain), 4),
            snow_in_hr=round(max(0.0, snow), 4),
            temperature_f=(
                round(self.temperature_f[idx], 1)
                if self.temperature_f[idx] is not None
                else None
            ),
            weather_code=self.weather_code[idx],
        )


def validate_departure_window(departure_dt_utc: datetime, now_utc: datetime | None = None) -> int:
    """Validate departure time against Open-Meteo past tolerance and forecast horizon."""
    ref_now = now_utc or datetime.now(timezone.utc)
    dep_utc = departure_dt_utc.astimezone(timezone.utc)

    past_tolerance = timedelta(hours=settings.WEATHER_PAST_HOURS_TOLERANCE)
    if dep_utc < ref_now - past_tolerance:
        raise ValidationError(
            f"Departure time cannot be more than {settings.WEATHER_PAST_HOURS_TOLERANCE} hours in the past.",
            code="departure_too_old",
        )

    max_horizon = ref_now + timedelta(days=OPEN_METEO_MAX_FORECAST_DAYS)
    if dep_utc > max_horizon:
        raise ValidationError(
            f"Departure time exceeds the {OPEN_METEO_MAX_FORECAST_DAYS}-day weather forecast horizon.",
            code="departure_beyond_horizon",
        )

    return 2 if dep_utc < ref_now else 0


def compute_needed_forecast_days(
    max_target_dt_utc: datetime | None,
    now_utc: datetime | None = None,
) -> int:
    """Compute minimal Open-Meteo `forecast_days` (3..16) to conserve daily weighted quota."""
    if max_target_dt_utc is None:
        return 4
    ref_now = now_utc or datetime.now(timezone.utc)
    delta_days = (max_target_dt_utc.astimezone(timezone.utc) - ref_now).total_seconds() / 86400.0
    return max(3, min(OPEN_METEO_MAX_FORECAST_DAYS, math.ceil(delta_days) + 1))


def _snap_coord(lat: float, lon: float) -> tuple[float, float]:
    return (
        round(round(lat / SPATIAL_SNAP_DEG) * SPATIAL_SNAP_DEG, 4),
        round(round(lon / SPATIAL_SNAP_DEG) * SPATIAL_SNAP_DEG, 4),
    )


def _to_finite_float(val: Any) -> float | None:
    if val is None:
        return None
    try:
        num = float(val)
    except (TypeError, ValueError):
        return None
    return num if math.isfinite(num) else None


def _convert_series(
    raw_values: Any,
    expected_len: int,
    factor: float,
    *,
    offset: float = 0.0,
) -> list[float | None]:
    if not isinstance(raw_values, list) or len(raw_values) != expected_len:
        raise UpstreamAPIError(
            "Weather provider returned mismatched hourly array lengths.",
            status_code=502,
            code="incomplete_weather_response",
        )
    out: list[float | None] = []
    for v in raw_values:
        num = _to_finite_float(v)
        out.append((num * factor + offset) if num is not None else None)
    return out


def _parse_single_location_payload(payload: dict[str, Any]) -> HourlyLocationSeries:
    hourly = payload.get("hourly")
    units = payload.get("hourly_units")
    if not isinstance(hourly, dict) or not isinstance(units, dict):
        raise UpstreamAPIError(
            "Weather provider response is missing hourly forecast data or units.",
            status_code=502,
            code="incomplete_weather_response",
        )

    raw_times = hourly.get("time")
    if not isinstance(raw_times, list) or not raw_times:
        raise UpstreamAPIError(
            "Weather provider response contains no hourly timestamps.",
            status_code=502,
            code="incomplete_weather_response",
        )

    parsed_times: list[datetime] = []
    for t_str in raw_times:
        if not isinstance(t_str, str):
            raise UpstreamAPIError(
                "Weather provider returned an invalid timestamp entry.",
                status_code=502,
                code="incomplete_weather_response",
            )
        try:
            dt = datetime.fromisoformat(t_str.replace("Z", "+00:00"))
        except ValueError as exc:
            raise UpstreamAPIError(
                f"Weather provider returned an unparseable timestamp '{t_str}'.",
                status_code=502,
                code="incomplete_weather_response",
            ) from exc
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        parsed_times.append(dt.astimezone(timezone.utc))

    n = len(parsed_times)

    wind_unit = str(units.get("wind_speed_10m", "")).strip()
    if wind_unit not in _WIND_TO_MPH:
        raise UpstreamAPIError(
            f"Unsupported wind speed unit '{wind_unit}' from weather provider.",
            status_code=502,
            code="unexpected_weather_unit",
        )
    gusts_unit = str(units.get("wind_gusts_10m", wind_unit)).strip()
    if gusts_unit not in _WIND_TO_MPH:
        raise UpstreamAPIError(
            f"Unsupported wind gusts unit '{gusts_unit}' from weather provider.",
            status_code=502,
            code="unexpected_weather_unit",
        )

    rain_unit = str(units.get("rain", "")).strip()
    if rain_unit not in _PRECIP_TO_INCH:
        raise UpstreamAPIError(
            f"Unsupported rain unit '{rain_unit}' from weather provider.",
            status_code=502,
            code="unexpected_weather_unit",
        )

    snow_unit = str(units.get("snowfall", "")).strip()
    if snow_unit not in _PRECIP_TO_INCH:
        raise UpstreamAPIError(
            f"Unsupported snowfall unit '{snow_unit}' from weather provider.",
            status_code=502,
            code="unexpected_weather_unit",
        )

    temp_unit = str(units.get("temperature_2m", "°F")).strip()
    if temp_unit in ("°C", "C"):
        temp_factor, temp_offset = 9.0 / 5.0, 32.0
    elif temp_unit in ("°F", "F"):
        temp_factor, temp_offset = 1.0, 0.0
    else:
        raise UpstreamAPIError(
            f"Unsupported temperature unit '{temp_unit}' from weather provider.",
            status_code=502,
            code="unexpected_weather_unit",
        )

    wind_mph = _convert_series(hourly.get("wind_speed_10m"), n, _WIND_TO_MPH[wind_unit])
    gusts_raw = hourly.get("wind_gusts_10m")
    wind_gusts_mph = (
        _convert_series(gusts_raw, n, _WIND_TO_MPH[gusts_unit])
        if gusts_raw is not None
        else [None] * n
    )
    rain_in = _convert_series(hourly.get("rain"), n, _PRECIP_TO_INCH[rain_unit])
    snow_in = _convert_series(hourly.get("snowfall"), n, _PRECIP_TO_INCH[snow_unit])

    temp_raw = hourly.get("temperature_2m")
    temperature_f = (
        _convert_series(temp_raw, n, temp_factor, offset=temp_offset)
        if temp_raw is not None
        else [None] * n
    )

    code_raw = hourly.get("weather_code")
    weather_code: list[int | None]
    if isinstance(code_raw, list) and len(code_raw) == n:
        weather_code = [
            int(c) if isinstance(c, (int, float)) and math.isfinite(c) else None
            for c in code_raw
        ]
    else:
        weather_code = [None] * n

    return HourlyLocationSeries(
        times=parsed_times,
        wind_mph=wind_mph,
        wind_gusts_mph=wind_gusts_mph,
        rain_in_hr=rain_in,
        snow_in_hr=snow_in,
        temperature_f=temperature_f,
        weather_code=weather_code,
        provider="open_meteo",
    )


def _parse_met_no_payload(payload: dict[str, Any]) -> HourlyLocationSeries:
    """Parse MET Norway Locationforecast 2.0 compact JSON with runtime unit verification."""
    props = payload.get("properties")
    if not isinstance(props, dict):
        raise UpstreamAPIError("MET Norway returned malformed payload.", status_code=502)

    meta = props.get("meta") or {}
    units = meta.get("units") or {}
    wind_unit = str(units.get("wind_speed", "")).strip()
    precip_unit = str(units.get("precipitation_amount", "")).strip()
    temp_unit = str(units.get("air_temperature", "celsius")).strip()

    if wind_unit not in _WIND_TO_MPH:
        raise UpstreamAPIError(f"Unsupported MET Norway wind unit '{wind_unit}'.", status_code=502)
    if precip_unit not in _PRECIP_TO_INCH:
        raise UpstreamAPIError(f"Unsupported MET Norway precip unit '{precip_unit}'.", status_code=502)

    wind_factor = _WIND_TO_MPH[wind_unit]
    precip_factor = _PRECIP_TO_INCH[precip_unit]

    timeseries = props.get("timeseries")
    if not isinstance(timeseries, list) or not timeseries:
        raise UpstreamAPIError("MET Norway returned no timeseries entries.", status_code=502)

    times: list[datetime] = []
    winds: list[float | None] = []
    gusts: list[float | None] = []
    rains: list[float | None] = []
    snows: list[float | None] = []
    temps: list[float | None] = []
    codes: list[int | None] = []

    for entry in timeseries:
        if not isinstance(entry, dict):
            continue
        t_str = entry.get("time")
        if not isinstance(t_str, str):
            continue
        try:
            dt = datetime.fromisoformat(t_str.replace("Z", "+00:00"))
        except ValueError:
            continue
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)

        data = entry.get("data") or {}
        instant = (data.get("instant") or {}).get("details") or {}
        wind_raw = _to_finite_float(instant.get("wind_speed"))
        temp_raw = _to_finite_float(instant.get("air_temperature"))

        temp_f: float | None = None
        if temp_raw is not None:
            temp_f = (temp_raw * 9.0 / 5.0 + 32.0) if temp_unit in ("celsius", "°C", "C") else temp_raw

        next_1h = data.get("next_1_hours")
        next_6h = data.get("next_6_hours")

        precip_in_hr: float | None = None
        symbol = ""
        if isinstance(next_1h, dict):
            amt = _to_finite_float((next_1h.get("details") or {}).get("precipitation_amount"))
            if amt is not None:
                precip_in_hr = max(0.0, amt * precip_factor)
            symbol = str((next_1h.get("summary") or {}).get("symbol_code") or "").lower()
        elif isinstance(next_6h, dict):
            amt = _to_finite_float((next_6h.get("details") or {}).get("precipitation_amount"))
            if amt is not None:
                precip_in_hr = max(0.0, (amt / 6.0) * precip_factor)
            symbol = str((next_6h.get("summary") or {}).get("symbol_code") or "").lower()

        if precip_in_hr is None:
            rain_val, snow_val = None, None
        elif precip_in_hr == 0.0:
            rain_val, snow_val = 0.0, 0.0
        elif "sleet" in symbol:
            rain_val = precip_in_hr * 0.5
            snow_val = precip_in_hr * 0.5 * 10.0  # 10:1 snow depth to liquid water equivalent
        elif "snow" in symbol:
            rain_val = 0.0
            snow_val = precip_in_hr * 10.0
        elif "rain" in symbol or "drizzle" in symbol:
            rain_val = precip_in_hr
            snow_val = 0.0
        elif temp_f is not None and temp_f <= 32.0:
            rain_val = 0.0
            snow_val = precip_in_hr * 10.0
        else:
            rain_val = precip_in_hr
            snow_val = 0.0

        times.append(dt.astimezone(timezone.utc))
        winds.append((wind_raw * wind_factor) if wind_raw is not None else None)
        gusts.append(None)
        rains.append(rain_val)
        snows.append(snow_val)
        temps.append(temp_f)
        codes.append(None)

    if not times:
        raise UpstreamAPIError("MET Norway returned no valid forecast timestamps.", status_code=502)

    return HourlyLocationSeries(
        times=times,
        wind_mph=winds,
        wind_gusts_mph=gusts,
        rain_in_hr=rains,
        snow_in_hr=snows,
        temperature_f=temps,
        weather_code=codes,
        provider="met_no",
    )


def _fetch_met_no_single(lat: float, lon: float) -> HourlyLocationSeries:
    url = f"{settings.MET_NO_BASE_URL}/weatherapi/locationforecast/2.0/compact"
    _, data = request_json(
        "GET",
        url,
        params={"lat": round(lat, 4), "lon": round(lon, 4)},
        service_name="MET Norway Weather API",
        retries=1,
    )
    if not isinstance(data, dict):
        raise UpstreamAPIError("MET Norway returned an unexpected response.", status_code=502)
    return _parse_met_no_payload(data)


def _fetch_met_no_batch(coords: list[tuple[float, float]]) -> list[HourlyLocationSeries]:
    with ThreadPoolExecutor(max_workers=min(8, max(1, len(coords)))) as pool:
        return list(pool.map(lambda c: _fetch_met_no_single(c[0], c[1]), coords))


def fetch_hourly_weather_batch(
    coords: list[tuple[float, float]],
    *,
    past_days: int = 0,
    forecast_days: int | None = None,
) -> list[HourlyLocationSeries]:
    """Fetch hourly forecast series for all `(lat, lon)` pairs with spatial dedup & caching."""
    if not coords:
        return []

    days_to_fetch = (
        OPEN_METEO_MAX_FORECAST_DAYS
        if forecast_days is None
        else max(3, min(OPEN_METEO_MAX_FORECAST_DAYS, int(forecast_days)))
    )
    now_bucket = datetime.now(timezone.utc).strftime("%Y%m%d%H")

    # Deduplicate nearby coordinates to Open-Meteo's ~0.05 deg resolution
    snapped_unique: list[tuple[float, float]] = []
    snap_to_unique_idx: dict[tuple[float, float], int] = {}
    coord_to_unique_idx: list[int] = []

    for lat, lon in coords:
        snapped = _snap_coord(lat, lon)
        if snapped not in snap_to_unique_idx:
            snap_to_unique_idx[snapped] = len(snapped_unique)
            snapped_unique.append(snapped)
        coord_to_unique_idx.append(snap_to_unique_idx[snapped])

    unique_series: list[HourlyLocationSeries | None] = [None] * len(snapped_unique)
    missing_indices: list[int] = []

    for idx, (slat, slon) in enumerate(snapped_unique):
        key = f"wx:{settings.OPEN_METEO_BASE_URL}:{now_bucket}:p{past_days}:d{days_to_fetch}:{slat}:{slon}"
        cached = cache.get(key)
        if cached is not None:
            unique_series[idx] = cached
        else:
            missing_indices.append(idx)

    url = f"{settings.OPEN_METEO_BASE_URL}/v1/forecast"
    for start in range(0, len(missing_indices), CHUNK_SIZE):
        chunk_indices = missing_indices[start : start + CHUNK_SIZE]
        chunk_coords = [snapped_unique[i] for i in chunk_indices]
        lats = ",".join(f"{c[0]:.4f}" for c in chunk_coords)
        lons = ",".join(f"{c[1]:.4f}" for c in chunk_coords)

        params: dict[str, Any] = {
            "latitude": lats,
            "longitude": lons,
            "hourly": "wind_speed_10m,wind_gusts_10m,rain,snowfall,weather_code,temperature_2m",
            "wind_speed_unit": "mph",
            "precipitation_unit": "inch",
            "temperature_unit": "fahrenheit",
            "timezone": "UTC",
            "forecast_days": days_to_fetch,
        }
        if past_days > 0:
            params["past_days"] = past_days

        try:
            _, data = request_json(
                "GET",
                url,
                params=params,
                service_name="Open-Meteo Weather API",
                retries=1,
            )
            if len(chunk_indices) == 1:
                if not isinstance(data, dict):
                    raise UpstreamAPIError(
                        "Open-Meteo returned an unexpected response type.",
                        status_code=502,
                        code="incomplete_weather_response",
                    )
                payloads = [data]
            else:
                if not isinstance(data, list) or len(data) != len(chunk_indices):
                    raise UpstreamAPIError(
                        "Open-Meteo multi-location response count mismatch.",
                        status_code=502,
                        code="incomplete_weather_response",
                    )
                payloads = data

            chunk_series = [_parse_single_location_payload(p) for p in payloads]

        except UpstreamAPIError as exc:
            if (
                settings.WEATHER_ENABLE_MET_FALLBACK
                and exc.status_code in (429, 502, 503)
                and exc.code in ("upstream_rate_limited", "upstream_http_error")
            ):
                chunk_series = _fetch_met_no_batch(chunk_coords)
            else:
                raise

        for idx, series in zip(chunk_indices, chunk_series):
            unique_series[idx] = series
            slat, slon = snapped_unique[idx]
            key = f"wx:{settings.OPEN_METEO_BASE_URL}:{now_bucket}:p{past_days}:d{days_to_fetch}:{slat}:{slon}"
            cache.set(key, series, timeout=settings.WEATHER_CACHE_TTL)

    return [unique_series[u_idx] for u_idx in coord_to_unique_idx]  # type: ignore[misc]
