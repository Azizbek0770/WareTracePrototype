"""
Robot missions and A* route metadata.
"""
from __future__ import annotations

from django.db import models

from audits.models import AuditSession
from warehouse.models import Bin, Warehouse


class RobotMission(models.Model):
    id = models.CharField(primary_key=True, max_length=64)
    code = models.CharField(max_length=64, unique=True)
    warehouse = models.ForeignKey(Warehouse, on_delete=models.CASCADE, db_column="warehouse_id", related_name="missions")
    audit = models.ForeignKey(AuditSession, on_delete=models.SET_NULL, db_column="audit_id", null=True, blank=True, related_name="missions")
    robot_id = models.CharField(max_length=64)
    target_bin = models.ForeignKey(Bin, on_delete=models.CASCADE, db_column="target_bin_id", related_name="missions")
    state = models.CharField(max_length=32)
    waypoints_json = models.JSONField(default=list)
    travel_distance_meters = models.FloatField(default=0.0)
    elapsed_seconds = models.FloatField(default=0.0)
    mast_height_meters = models.FloatField(default=0.55)
    simulated_observation_json = models.JSONField(null=True, blank=True)
    created_by = models.CharField(max_length=128)
    created_at = models.DateTimeField()
    updated_at = models.DateTimeField()

    class Meta:
        db_table = "robot_missions"
        ordering = ["-created_at"]
