"""Shared HTTP client utilities with timeouts, User-Agent, and bounded retries."""

from __future__ import annotations

import time
from typing import Any

import requests
from django.conf import settings

from routing.exceptions import UpstreamAPIError


def request_json(
    method: str,
    url: str,
    *,
    params: dict[str, Any] | None = None,
    json_body: dict[str, Any] | None = None,
    headers: dict[str, str] | None = None,
    timeout: float | None = None,
    retries: int = 1,
    service_name: str = "Upstream API",
    allow_error_json_statuses: tuple[int, ...] = (),
) -> tuple[int, Any]:
    """Execute an HTTP request and return `(status_code, parsed_json)`.

    Retries transient network errors, 429, and 5xx responses up to `retries` times.
    Raises `UpstreamAPIError` on timeout, rate limiting, invalid JSON, or HTTP failure.
    """
    req_timeout = timeout if timeout is not None else settings.API_TIMEOUT_SECONDS
    req_headers = {
        "User-Agent": settings.API_USER_AGENT,
        "Accept": "application/json",
    }
    if headers:
        req_headers.update(headers)

    last_exc: Exception | None = None
    attempts = max(1, retries + 1)

    for attempt in range(attempts):
        try:
            resp = requests.request(
                method=method,
                url=url,
                params=params,
                json=json_body,
                headers=req_headers,
                timeout=req_timeout,
            )
        except requests.Timeout as exc:
            last_exc = exc
            if attempt < attempts - 1:
                time.sleep(0.4 * (2**attempt))
                continue
            raise UpstreamAPIError(
                f"{service_name} timed out after {req_timeout:.1f}s.",
                status_code=504,
                code="upstream_timeout",
            ) from exc
        except requests.RequestException as exc:
            last_exc = exc
            if attempt < attempts - 1:
                time.sleep(0.4 * (2**attempt))
                continue
            raise UpstreamAPIError(
                f"{service_name} request failed: {exc}",
                status_code=502,
                code="upstream_connection_error",
            ) from exc

        if resp.status_code in allow_error_json_statuses:
            try:
                return resp.status_code, resp.json()
            except ValueError:
                pass

        if resp.status_code == 429 or resp.status_code >= 500:
            if attempt < attempts - 1:
                retry_after = resp.headers.get("Retry-After")
                delay = 0.5 * (2**attempt)
                if retry_after and retry_after.isdigit():
                    delay = min(float(retry_after), 2.5)
                time.sleep(delay)
                continue
            if resp.status_code == 429:
                raise UpstreamAPIError(
                    f"{service_name} rate limit reached. Please retry shortly.",
                    status_code=503,
                    code="upstream_rate_limited",
                )
            raise UpstreamAPIError(
                f"{service_name} returned HTTP {resp.status_code}.",
                status_code=502,
                code="upstream_http_error",
            )

        if resp.status_code >= 400:
            raise UpstreamAPIError(
                f"{service_name} rejected the request (HTTP {resp.status_code}).",
                status_code=502,
                code="upstream_http_error",
            )

        try:
            return resp.status_code, resp.json()
        except ValueError as exc:
            raise UpstreamAPIError(
                f"{service_name} returned invalid JSON.",
                status_code=502,
                code="upstream_invalid_json",
            ) from exc

    raise UpstreamAPIError(
        f"{service_name} failed after retries: {last_exc}",
        status_code=502,
        code="upstream_error",
    )
