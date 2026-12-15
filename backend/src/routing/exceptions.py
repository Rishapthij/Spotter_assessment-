"""Domain and upstream service exceptions for the routing app."""


class RoutingServiceError(Exception):
    """Base exception carrying an HTTP status code and structured error code."""

    def __init__(self, message: str, *, status_code: int = 400, code: str = "bad_request"):
        super().__init__(message)
        self.message = message
        self.status_code = status_code
        self.code = code


class ValidationError(RoutingServiceError):
    def __init__(self, message: str, *, code: str = "validation_error"):
        super().__init__(message, status_code=400, code=code)


class UpstreamAPIError(RoutingServiceError):
    def __init__(
        self,
        message: str,
        *,
        status_code: int = 502,
        code: str = "upstream_error",
    ):
        super().__init__(message, status_code=status_code, code=code)
