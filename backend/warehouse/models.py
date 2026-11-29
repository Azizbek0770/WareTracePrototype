"""
Warehouse topology, expected stock baseline, handling units, inspections, notifications, and live system events.
"""
from __future__ import annotations

from django.db import models
from django.db.models import Q


class Warehouse(models.Model):
    id = models.CharField(primary_key=True, max_length=64)
    code = models.CharField(max_length=64, unique=True)
    name = models.CharField(max_length=255)
    facility_location = models.CharField(max_length=255)
    width_meters = models.FloatField()
    depth_meters = models.FloatField()
    dock_x = models.FloatField()
    dock_z = models.FloatField()
    created_at = models.DateTimeField()

    class Meta:
        db_table = "warehouses"
        ordering = ["code"]


class Zone(models.Model):
    ZONE_TYPES = [
        ("STORAGE", "Storage"),
        ("RECEIVING", "Receiving"),
        ("QUARANTINE", "Quarantine"),
        ("DISPATCH", "Dispatch"),
    ]

    id = models.CharField(primary_key=True, max_length=64)
    warehouse = models.ForeignKey(Warehouse, on_delete=models.CASCADE, db_column="warehouse_id", related_name="zones")
    code = models.CharField(max_length=64)
    name = models.CharField(max_length=255)
    zone_type = models.CharField(max_length=32, choices=ZONE_TYPES)
    min_x = models.FloatField()
    max_x = models.FloatField()
    min_z = models.FloatField()
    max_z = models.FloatField()

    class Meta:
        db_table = "zones"
        constraints = [
            models.UniqueConstraint(fields=["warehouse", "code"], name="uq_zone_wh_code"),
        ]
        ordering = ["code"]


class Rack(models.Model):
    FACINGS = [
        ("NORTH", "North"),
        ("SOUTH", "South"),
        ("EAST", "East"),
        ("WEST", "West"),
    ]

    id = models.CharField(primary_key=True, max_length=64)
    warehouse = models.ForeignKey(Warehouse, on_delete=models.CASCADE, db_column="warehouse_id", related_name="racks")
    zone = models.ForeignKey(Zone, on_delete=models.CASCADE, db_column="zone_id", related_name="racks")
    code = models.CharField(max_length=64)
    aisle = models.CharField(max_length=64)
    pos_x = models.FloatField()
    pos_z = models.FloatField()
    width = models.FloatField()
    depth = models.FloatField()
    levels = models.IntegerField()
    facing = models.CharField(max_length=16, choices=FACINGS)

    class Meta:
        db_table = "racks"
        constraints = [
            models.UniqueConstraint(fields=["warehouse", "code"], name="uq_rack_wh_code"),
        ]
        ordering = ["code"]


class Bin(models.Model):
    id = models.CharField(primary_key=True, max_length=64)
    warehouse = models.ForeignKey(Warehouse, on_delete=models.CASCADE, db_column="warehouse_id", related_name="bins")
    zone = models.ForeignKey(Zone, on_delete=models.CASCADE, db_column="zone_id", related_name="bins")
    rack = models.ForeignKey(Rack, on_delete=models.CASCADE, db_column="rack_id", related_name="bins")
    code = models.CharField(max_length=64)
    aisle = models.CharField(max_length=64)
    level = models.IntegerField()
    bay = models.IntegerField()
    pos_x = models.FloatField()
    pos_y = models.FloatField()
    pos_z = models.FloatField()
    width = models.FloatField()
    height = models.FloatField()
    depth = models.FloatField()
    standoff_x = models.FloatField()
    standoff_z = models.FloatField()
    capacity_units = models.IntegerField()
    max_weight_kg = models.FloatField()
    is_quarantine = models.BooleanField(default=False)

    class Meta:
        db_table = "bins"
        constraints = [
            models.UniqueConstraint(fields=["warehouse", "code"], name="uq_bin_wh_code"),
        ]
        ordering = ["code"]


class Sku(models.Model):
    id = models.CharField(primary_key=True, max_length=64)
    code = models.CharField(max_length=64, unique=True)
    name = models.CharField(max_length=255)
    category = models.CharField(max_length=128)
    barcode = models.CharField(max_length=128, unique=True)
    length_cm = models.FloatField()
    width_cm = models.FloatField()
    height_cm = models.FloatField()
    weight_kg = models.FloatField()
    fragile = models.BooleanField(default=False)
    unit_value_usd = models.FloatField(null=True, blank=True)

    class Meta:
        db_table = "skus"
        ordering = ["code"]


class ExpectedInventory(models.Model):
    id = models.CharField(primary_key=True, max_length=64)
    warehouse = models.ForeignKey(Warehouse, on_delete=models.CASCADE, db_column="warehouse_id", related_name="inventory")
    bin = models.ForeignKey(Bin, on_delete=models.CASCADE, db_column="bin_id", related_name="inventory")
    sku = models.ForeignKey(Sku, on_delete=models.CASCADE, db_column="sku_id", related_name="inventory")
    expected_quantity = models.IntegerField()
    quarantined_quantity = models.IntegerField(default=0)
    revision = models.IntegerField(default=1)
    last_counted_at = models.DateTimeField(null=True, blank=True)
    updated_at = models.DateTimeField()

    class Meta:
        db_table = "expected_inventory"
        constraints = [
            models.UniqueConstraint(fields=["warehouse", "bin", "sku"], name="uq_exp_inv_wh_bin_sku"),
            models.CheckConstraint(condition=Q(expected_quantity__gte=0), name="chk_exp_qty_nonneg"),
            models.CheckConstraint(condition=Q(quarantined_quantity__gte=0), name="chk_qrn_qty_nonneg"),
        ]


class HandlingUnit(models.Model):
    STATUS_CHOICES = [
        ("AVAILABLE", "Available"),
        ("QUARANTINED", "Quarantined"),
        ("IN_INSPECTION", "In Inspection"),
        ("HOLD", "Hold"),
        ("DISPATCHED", "Dispatched"),
    ]

    id = models.CharField(primary_key=True, max_length=64)
    hu_code = models.CharField(max_length=64, unique=True)
    barcode = models.CharField(max_length=128, unique=True)
    warehouse = models.ForeignKey(Warehouse, on_delete=models.CASCADE, db_column="warehouse_id", related_name="handling_units")
    bin = models.ForeignKey(Bin, on_delete=models.SET_NULL, db_column="bin_id", null=True, blank=True, related_name="handling_units")
    sku = models.ForeignKey(Sku, on_delete=models.CASCADE, db_column="sku_id", related_name="handling_units")
    quantity = models.IntegerField()
    status = models.CharField(max_length=32, choices=STATUS_CHOICES)
    lot_number = models.CharField(max_length=128)
    received_at = models.DateTimeField()
    updated_at = models.DateTimeField()

    class Meta:
        db_table = "handling_units"
        constraints = [
            models.CheckConstraint(condition=Q(quantity__gte=0), name="chk_hu_qty_nonneg"),
        ]
        ordering = ["-updated_at"]


class InventoryTransaction(models.Model):
    TX_TYPES = [
        ("RECEIPT", "Receipt"),
        ("PUTAWAY", "Putaway"),
        ("PICK", "Pick"),
        ("TRANSFER", "Transfer"),
        ("TRANSFER_OUT", "Transfer Out"),
        ("QUARANTINE_MOVE", "Quarantine Move"),
        ("AUTHORIZED_ADJUSTMENT", "Authorized Adjustment"),
        ("INSPECTION_HOLD", "Inspection Hold"),
    ]
    ORIGINS = [("LIVE", "Live"), ("SIMULATED", "Simulated")]

    id = models.CharField(primary_key=True, max_length=64)
    warehouse = models.ForeignKey(Warehouse, on_delete=models.CASCADE, db_column="warehouse_id", related_name="transactions")
    bin = models.ForeignKey(Bin, on_delete=models.SET_NULL, db_column="bin_id", null=True, blank=True, related_name="transactions")
    sku = models.ForeignKey(Sku, on_delete=models.CASCADE, db_column="sku_id", related_name="transactions")
    handling_unit = models.ForeignKey(
        HandlingUnit,
        on_delete=models.SET_NULL,
        db_column="handling_unit_id",
        null=True,
        blank=True,
        related_name="transactions",
    )
    transaction_type = models.CharField(max_length=64, choices=TX_TYPES)
    quantity_delta = models.IntegerField()
    previous_revision = models.IntegerField()
    new_revision = models.IntegerField()
    actor = models.CharField(max_length=128)
    reason = models.TextField()
    origin = models.CharField(max_length=16, choices=ORIGINS)
    created_at = models.DateTimeField()

    class Meta:
        db_table = "inventory_transactions"
        ordering = ["-created_at"]


class InspectionRecord(models.Model):
    VERDICTS = [("PASS", "Pass"), ("FAIL", "Fail")]

    id = models.CharField(primary_key=True, max_length=64)
    warehouse = models.ForeignKey(Warehouse, on_delete=models.CASCADE, db_column="warehouse_id", related_name="inspections")
    handling_unit = models.ForeignKey(HandlingUnit, on_delete=models.CASCADE, db_column="handling_unit_id", related_name="inspections")
    verdict = models.CharField(max_length=16, choices=VERDICTS)
    checklist_json = models.JSONField(default=dict)
    notes = models.TextField()
    evidence_ref = models.CharField(max_length=128, null=True, blank=True)
    inspector = models.CharField(max_length=128)
    created_at = models.DateTimeField()

    class Meta:
        db_table = "inspection_records"
        ordering = ["-created_at"]


class Notification(models.Model):
    id = models.CharField(primary_key=True, max_length=64)
    warehouse = models.ForeignKey(Warehouse, on_delete=models.CASCADE, db_column="warehouse_id", related_name="notifications")
    dedupe_key = models.CharField(max_length=255, unique=True)
    severity = models.CharField(max_length=32)
    title = models.CharField(max_length=255)
    message = models.TextField()
    entity_type = models.CharField(max_length=32)
    entity_id = models.CharField(max_length=64)
    acknowledged = models.BooleanField(default=False)
    acknowledged_by = models.CharField(max_length=128, null=True, blank=True)
    created_at = models.DateTimeField()

    class Meta:
        db_table = "notifications"
        ordering = ["-created_at"]


class SystemEvent(models.Model):
    CATEGORIES = [
        ("AMR_STATUS", "AMR Status"),
        ("BIN_INSPECTION", "Bin Inspection"),
        ("ROLE_SWITCH", "Role Switch"),
        ("AUDIT_EVENT", "Audit Event"),
        ("OBSERVATION", "Observation"),
        ("SAP_BRIDGE", "SAP Bridge"),
        ("SYSTEM", "System"),
    ]
    SEVERITIES = [("INFO", "Info"), ("WARNING", "Warning"), ("CRITICAL", "Critical")]
    ORIGINS = [("LIVE", "Live"), ("SIMULATED", "Simulated")]

    id = models.CharField(primary_key=True, max_length=64)
    warehouse = models.ForeignKey(Warehouse, on_delete=models.CASCADE, db_column="warehouse_id", null=True, blank=True, related_name="system_events")
    category = models.CharField(max_length=32, choices=CATEGORIES)
    severity = models.CharField(max_length=16, choices=SEVERITIES)
    title = models.CharField(max_length=255)
    detail = models.TextField()
    actor = models.CharField(max_length=128)
    actor_role = models.CharField(max_length=32)
    entity_ref = models.CharField(max_length=128, null=True, blank=True)
    origin = models.CharField(max_length=16, choices=ORIGINS)
    sap_object = models.CharField(max_length=128, null=True, blank=True)
    created_at = models.DateTimeField()

    class Meta:
        db_table = "system_events"
        indexes = [
            models.Index(fields=["-created_at"], name="idx_system_events_created"),
            models.Index(fields=["warehouse", "-created_at"], name="idx_system_events_wh"),
        ]
        ordering = ["-created_at"]
