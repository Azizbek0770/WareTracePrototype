"""Django Admin configuration for AMR missions."""
from __future__ import annotations

from django.contrib import admin

from robotics.models import RobotMission


@admin.register(RobotMission)
class RobotMissionAdmin(admin.ModelAdmin):
    list_display = (
        "id",
        "code",
        "warehouse",
        "audit",
        "robot_id",
        "target_bin",
        "state",
        "travel_distance_meters",
        "elapsed_seconds",
        "created_by",
        "created_at",
    )
    list_filter = ("state", "robot_id", "warehouse")
    search_fields = ("id", "code", "robot_id", "created_by")
    raw_id_fields = ("audit", "target_bin")
