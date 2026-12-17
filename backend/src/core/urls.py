"""URL configuration for core project."""

from django.conf import settings
from django.urls import include, path, re_path
from django.views.generic import TemplateView

urlpatterns = [
    path("api/", include("routing.urls")),
]

if (settings.FRONTEND_DIST_DIR / "index.html").exists():
    urlpatterns += [
        re_path(
            r"^(?!api/|static/|assets/).*$",
            TemplateView.as_view(template_name="index.html"),
            name="spa-index",
        )
    ]
