"""Django Admin configuration for optimization scenarios."""
from __future__ import annotations

from django.contrib import admin

from optimization.models import OptimizationScenario


@admin.register(OptimizationScenario)
class OptimizationScenarioAdmin(admin.ModelAdmin):
    list_display = ("id", "name", "warehouse", "scenario_type", "status", "created_by", "created_at")
    list_filter = ("scenario_type", "status", "warehouse")
    search_fields = ("id", "name", "algorithm_note", "created_by")
