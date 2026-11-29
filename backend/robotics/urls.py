from django.urls import path

from robotics.views import MissionCreateView, MissionUpdateView

urlpatterns = [
    path("missions", MissionCreateView.as_view(), name="mission-create"),
    path("missions/<str:mission_id>", MissionUpdateView.as_view(), name="mission-update"),
]
