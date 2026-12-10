from django.urls import path
from .views import analyze_trip, geocode, health

urlpatterns = [
    path("api/health", health),
    path("api/geocode", geocode),
    path("api/analyze", analyze_trip),
]

