"""Django settings for the Weather-Aware Truck Routing backend."""

from __future__ import annotations

import os
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent  # backend/src
REPO_DIR = BASE_DIR.parent.parent  # repo root

DEBUG = os.environ.get("DJANGO_DEBUG", "True").lower() in ("1", "true", "yes")

SECRET_KEY = os.environ.get(
    "DJANGO_SECRET_KEY",
    "dev-only-insecure-key-replace-in-production",
)

ALLOWED_HOSTS = [
    h.strip()
    for h in os.environ.get("DJANGO_ALLOWED_HOSTS", "localhost,127.0.0.1").split(",")
    if h.strip()
]

CORS_ALLOWED_ORIGINS = [
    o.strip()
    for o in os.environ.get(
        "CORS_ALLOWED_ORIGINS",
        "http://localhost:5173,http://127.0.0.1:5173",
    ).split(",")
    if o.strip()
]
CORS_ALLOW_ALL_ORIGINS = os.environ.get("CORS_ALLOW_ALL_ORIGINS", "False").lower() in (
    "1",
    "true",
    "yes",
)

INSTALLED_APPS = [
    "corsheaders",
    "django.contrib.contenttypes",
    "django.contrib.staticfiles",
    "routing",
]

MIDDLEWARE = [
    "django.middleware.security.SecurityMiddleware",
    "django.middleware.gzip.GZipMiddleware",
    "whitenoise.middleware.WhiteNoiseMiddleware",
    "corsheaders.middleware.CorsMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
]

ROOT_URLCONF = "core.urls"

FRONTEND_DIST_DIR = Path(
    os.environ.get("FRONTEND_DIST_DIR", str(REPO_DIR / "frontend" / "dist"))
)

TEMPLATES = [
    {
        "BACKEND": "django.template.backends.django.DjangoTemplates",
        "DIRS": [FRONTEND_DIST_DIR] if FRONTEND_DIST_DIR.exists() else [],
        "APP_DIRS": True,
        "OPTIONS": {
            "context_processors": [
                "django.template.context_processors.request",
            ],
        },
    },
]

WSGI_APPLICATION = "core.wsgi.application"

DATABASES = {
    "default": {
        "ENGINE": "django.db.backends.sqlite3",
        "NAME": os.environ.get("DJANGO_DB_PATH", str(BASE_DIR.parent / "db.sqlite3")),
    }
}

# Shared filesystem cache across Gunicorn workers (overridable via DJANGO_CACHE_DIR)
CACHES = {
    "default": {
        "BACKEND": "django.core.cache.backends.filebased.FileBasedCache",
        "LOCATION": os.environ.get("DJANGO_CACHE_DIR", str(BASE_DIR.parent / ".django_cache")),
        "OPTIONS": {"MAX_ENTRIES": 5000},
    }
}

LANGUAGE_CODE = "en-us"
TIME_ZONE = "UTC"
USE_I18N = False
USE_TZ = True

STATIC_URL = "/static/"
STATIC_ROOT = BASE_DIR.parent / "staticfiles"
STATICFILES_DIRS = (
    [FRONTEND_DIST_DIR / "assets"]
    if (FRONTEND_DIST_DIR / "assets").exists()
    else []
)
WHITENOISE_ROOT = str(FRONTEND_DIST_DIR) if FRONTEND_DIST_DIR.exists() else None

STORAGES = {
    "staticfiles": {
        "BACKEND": "whitenoise.storage.CompressedManifestStaticFilesStorage",
    },
}

if not DEBUG:
    SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https")
    SECURE_SSL_REDIRECT = os.environ.get("DJANGO_SECURE_SSL_REDIRECT", "False").lower() in (
        "1",
        "true",
        "yes",
    )
    SECURE_CONTENT_TYPE_NOSNIFF = True
    X_FRAME_OPTIONS = "DENY"

# ---------------------------------------------------------------------------
# Third-Party API & Domain Policy Configuration
# ---------------------------------------------------------------------------
OSRM_BASE_URL = os.environ.get(
    "OSRM_BASE_URL", "https://router.project-osrm.org"
).rstrip("/")
OPEN_METEO_GEO_BASE_URL = os.environ.get(
    "OPEN_METEO_GEO_BASE_URL", "https://geocoding-api.open-meteo.com"
).rstrip("/")
NOMINATIM_BASE_URL = os.environ.get(
    "NOMINATIM_BASE_URL", "https://nominatim.openstreetmap.org"
).rstrip("/")
OPEN_METEO_BASE_URL = os.environ.get(
    "OPEN_METEO_BASE_URL", "https://api.open-meteo.com"
).rstrip("/")
MET_NO_BASE_URL = os.environ.get(
    "MET_NO_BASE_URL", "https://api.met.no"
).rstrip("/")
WEATHER_ENABLE_MET_FALLBACK = os.environ.get(
    "WEATHER_ENABLE_MET_FALLBACK", "True"
).lower() in ("1", "true", "yes")

API_TIMEOUT_SECONDS = float(os.environ.get("API_TIMEOUT_SECONDS", "15.0"))
API_USER_AGENT = os.environ.get(
    "API_USER_AGENT",
    "SpotterWeatherTruckRouter/1.0 (https://github.com/spotter-assessment)",
)

GEOCODE_CACHE_TTL = int(os.environ.get("GEOCODE_CACHE_TTL", "86400"))
ROUTE_CACHE_TTL = int(os.environ.get("ROUTE_CACHE_TTL", "1800"))
WEATHER_CACHE_TTL = int(os.environ.get("WEATHER_CACHE_TTL", "900"))

MIN_WEATHER_COVERAGE_PCT = float(os.environ.get("MIN_WEATHER_COVERAGE_PCT", "80.0"))
HEATMAP_MAX_POINTS = int(os.environ.get("HEATMAP_MAX_POINTS", "55"))
WEATHER_PAST_HOURS_TOLERANCE = int(os.environ.get("WEATHER_PAST_HOURS_TOLERANCE", "24"))
