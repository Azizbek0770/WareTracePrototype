"""
Heuristic optimization scenarios requiring explicit supervisor approval.
"""
from __future__ import annotations

from django.db import models

from warehouse.models import Warehouse


class OptimizationScenario(models.Model):
    SCENARIO_TYPES = [
        ("REPACKAGING", "Repackaging"),
        ("STORAGE", "Storage"),
        ("AUDIT_PRIORITY", "Audit Priority"),
    ]
    STATUSES = [
        ("PROPOSED", "Proposed"),
        ("APPROVED", "Approved"),
        ("REJECTED", "Rejected"),
    ]

    id = models.CharField(primary_key=True, max_length=64)
    warehouse = models.ForeignKey(Warehouse, on_delete=models.CASCADE, db_column="warehouse_id", related_name="optimization_scenarios")
    scenario_type = models.CharField(max_length=32, choices=SCENARIO_TYPES)
    name = models.CharField(max_length=255)
    algorithm_note = models.TextField()
    input_json = models.JSONField(default=dict)
    result_json = models.JSONField(default=dict)
    status = models.CharField(max_length=24, choices=STATUSES)
    created_by = models.CharField(max_length=128)
    created_at = models.DateTimeField()

    class Meta:
        db_table = "optimization_scenarios"
        ordering = ["-created_at"]
