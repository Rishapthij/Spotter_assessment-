"""URL patterns for the routing API."""

from django.urls import path

from routing import views

urlpatterns = [
    path("health/", views.health_view, name="health"),
    path("locations/suggest/", views.suggest_locations_view, name="locations-suggest"),
    path("geocode/", views.suggest_locations_view, name="geocode-autocomplete"),
    path("routes/analyze/", views.analyze_routes_view, name="analyze-routes"),
]
