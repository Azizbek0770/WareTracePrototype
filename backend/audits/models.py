"""
Inventory audit sessions, frozen baseline snapshots, deduplicated stock observations, findings, and append-only reviews.
"""
from __future__ import annotations

from django.db import models
from django.db.models import Q

from warehouse.models import Bin, Sku, Warehouse


class AuditSession(models.Model):
    MODES = [("LIVE", "Live"), ("SIMULATED", "Simulated")]
    STATUSES = [("ACTIVE", "Active"), ("COMPARED", "Compared"), ("CLOSED", "Closed")]

    id = models.CharField(primary_key=True, max_length=64)
    code = models.CharField(max_length=64, unique=True)
    warehouse = models.ForeignKey(Warehouse, on_delete=models.CASCADE, db_column="warehouse_id", related_name="audits")
    mode = models.CharField(max_length=16, choices=MODES)
    status = models.CharField(max_length=16, choices=STATUSES)
    scope_bin_ids_json = models.JSONField(default=list)
    created_by = models.CharField(max_length=128)
    notes = models.TextField(blank=True)
    started_at = models.DateTimeField()
    completed_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "audit_sessions"
        ordering = ["-started_at"]


class AuditSnapshot(models.Model):
    id = models.CharField(primary_key=True, max_length=64)
    audit = models.ForeignKey(AuditSession, on_delete=models.CASCADE, db_column="audit_id", related_name="snapshots")
    warehouse = models.ForeignKey(Warehouse, on_delete=models.CASCADE, db_column="warehouse_id")
    bin = models.ForeignKey(Bin, on_delete=models.CASCADE, db_column="bin_id")
    sku = models.ForeignKey(Sku, on_delete=models.CASCADE, db_column="sku_id")
    expected_quantity = models.IntegerField()
    inventory_revision = models.IntegerField()
    captured_at = models.DateTimeField()

    class Meta:
        db_table = "audit_snapshots"
        constraints = [
            models.UniqueConstraint(fields=["audit", "bin", "sku"], name="uq_snapshot_audit_bin_sku"),
        ]


class StockObservation(models.Model):
    SOURCES = [
        ("MANUAL_COUNT", "Manual Count"),
        ("HANDHELD_SCANNER", "Handheld Scanner"),
        ("CSV_IMPORT", "CSV Import"),
        ("SIMULATED_AMR", "Simulated AMR"),
    ]
    ORIGINS = [("LIVE", "Live"), ("SIMULATED", "Simulated")]

    id = models.CharField(primary_key=True, max_length=64)
    audit = models.ForeignKey(AuditSession, on_delete=models.CASCADE, db_column="audit_id", related_name="observations")
    warehouse = models.ForeignKey(Warehouse, on_delete=models.CASCADE, db_column="warehouse_id")
    event_id = models.CharField(max_length=128, unique=True)
    source = models.CharField(max_length=32, choices=SOURCES)
    device_id = models.CharField(max_length=64, null=True, blank=True)
    bin = models.ForeignKey(Bin, on_delete=models.CASCADE, db_column="bin_id")
    sku = models.ForeignKey(Sku, on_delete=models.CASCADE, db_column="sku_id")
    observed_quantity = models.IntegerField()
    actor = models.CharField(max_length=128)
    handling_unit_code = models.CharField(max_length=64, null=True, blank=True)
    observed_at = models.DateTimeField()
    notes = models.TextField(null=True, blank=True)
    origin = models.CharField(max_length=16, choices=ORIGINS)

    class Meta:
        db_table = "stock_observations"
        constraints = [
            models.CheckConstraint(condition=Q(observed_quantity__gte=0), name="chk_obs_qty_nonneg"),
        ]
        ordering = ["-observed_at"]


class AuditFinding(models.Model):
    STATES = [
        ("OPEN", "Open"),
        ("IN_REVIEW", "In Review"),
        ("ESCALATED", "Escalated"),
        ("RESOLVED", "Resolved"),
        ("DISMISSED", "Dismissed"),
    ]
    ORIGINS = [("LIVE", "Live"), ("SIMULATED", "Simulated")]

    id = models.CharField(primary_key=True, max_length=64)
    audit = models.ForeignKey(AuditSession, on_delete=models.CASCADE, db_column="audit_id", related_name="findings")
    rule_id = models.CharField(max_length=64)
    warehouse = models.ForeignKey(Warehouse, on_delete=models.CASCADE, db_column="warehouse_id", related_name="findings")
    bin = models.ForeignKey(Bin, on_delete=models.CASCADE, db_column="bin_id")
    sku = models.ForeignKey(Sku, on_delete=models.CASCADE, db_column="sku_id")
    handling_unit_code = models.CharField(max_length=64, null=True, blank=True)
    expected_quantity = models.IntegerField()
    observed_quantity = models.IntegerField(null=True, blank=True)
    discrepancy = models.IntegerField(null=True, blank=True)
    finding_type = models.CharField(max_length=48)
    severity = models.CharField(max_length=16)
    priority_score = models.IntegerField()
    state = models.CharField(max_length=24, choices=STATES)
    source = models.CharField(max_length=32)
    origin = models.CharField(max_length=16, choices=ORIGINS)
    observation_event_id = models.CharField(max_length=128, null=True, blank=True)
    device_id = models.CharField(max_length=64, null=True, blank=True)
    assigned_to = models.CharField(max_length=128, null=True, blank=True)
    supporting_tx_ids_json = models.JSONField(default=list)
    suggested_steps_json = models.JSONField(default=list)
    detected_at = models.DateTimeField()
    resolved_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "audit_findings"
        constraints = [
            models.UniqueConstraint(
                fields=["audit", "bin", "sku", "finding_type"],
                name="uq_finding_audit_bin_sku_type",
            ),
        ]
        ordering = ["-priority_score", "-detected_at"]


class FindingReview(models.Model):
    id = models.CharField(primary_key=True, max_length=64)
    finding = models.ForeignKey(AuditFinding, on_delete=models.CASCADE, db_column="finding_id", related_name="reviews")
    action = models.CharField(max_length=64)
    actor = models.CharField(max_length=128)
    actor_role = models.CharField(max_length=32)
    notes = models.TextField()
    previous_state = models.CharField(max_length=24)
    new_state = models.CharField(max_length=24)
    created_at = models.DateTimeField()

    class Meta:
        db_table = "finding_reviews"
        ordering = ["created_at"]
