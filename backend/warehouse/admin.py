"""Django Admin configuration for warehouse topology, stock, transactions, notifications, and events."""
from __future__ import annotations

from django.contrib import admin

from warehouse.models import (
    Bin,
    ExpectedInventory,
    HandlingUnit,
    InspectionRecord,
    InventoryTransaction,
    Notification,
    Rack,
    Sku,
    SystemEvent,
    Warehouse,
    Zone,
)


@admin.register(Warehouse)
class WarehouseAdmin(admin.ModelAdmin):
    list_display = ("id", "code", "name", "facility_location", "width_meters", "depth_meters", "created_at")
    search_fields = ("id", "code", "name", "facility_location")
    ordering = ("code",)


@admin.register(Zone)
class ZoneAdmin(admin.ModelAdmin):
    list_display = ("id", "code", "name", "warehouse", "zone_type", "min_x", "max_x", "min_z", "max_z")
    list_filter = ("zone_type", "warehouse")
    search_fields = ("id", "code", "name")


@admin.register(Rack)
class RackAdmin(admin.ModelAdmin):
    list_display = ("id", "code", "warehouse", "zone", "aisle", "levels", "facing", "pos_x", "pos_z")
    list_filter = ("facing", "warehouse", "aisle")
    search_fields = ("id", "code", "aisle")


@admin.register(Bin)
class BinAdmin(admin.ModelAdmin):
    list_display = (
        "id",
        "code",
        "warehouse",
        "zone",
        "rack",
        "aisle",
        "level",
        "bay",
        "capacity_units",
        "max_weight_kg",
        "is_quarantine",
    )
    list_filter = ("is_quarantine", "warehouse", "aisle")
    search_fields = ("id", "code", "aisle")


@admin.register(Sku)
class SkuAdmin(admin.ModelAdmin):
    list_display = ("id", "code", "name", "category", "barcode", "weight_kg", "fragile", "unit_value_usd")
    list_filter = ("category", "fragile")
    search_fields = ("id", "code", "name", "barcode")


@admin.register(ExpectedInventory)
class ExpectedInventoryAdmin(admin.ModelAdmin):
    list_display = (
        "id",
        "warehouse",
        "bin",
        "sku",
        "expected_quantity",
        "quarantined_quantity",
        "revision",
        "last_counted_at",
        "updated_at",
    )
    list_filter = ("warehouse",)
    search_fields = ("id", "bin__code", "sku__code", "sku__name")
    raw_id_fields = ("bin", "sku")


@admin.register(HandlingUnit)
class HandlingUnitAdmin(admin.ModelAdmin):
    list_display = ("id", "hu_code", "barcode", "warehouse", "bin", "sku", "quantity", "status", "lot_number", "updated_at")
    list_filter = ("status", "warehouse")
    search_fields = ("id", "hu_code", "barcode", "lot_number")
    raw_id_fields = ("bin", "sku")


@admin.register(InventoryTransaction)
class InventoryTransactionAdmin(admin.ModelAdmin):
    list_display = (
        "id",
        "warehouse",
        "transaction_type",
        "origin",
        "bin",
        "sku",
        "quantity_delta",
        "previous_revision",
        "new_revision",
        "actor",
        "created_at",
    )
    list_filter = ("transaction_type", "origin", "warehouse")
    search_fields = ("id", "actor", "reason")
    readonly_fields = ("created_at",)
    raw_id_fields = ("bin", "sku", "handling_unit")


@admin.register(InspectionRecord)
class InspectionRecordAdmin(admin.ModelAdmin):
    list_display = ("id", "warehouse", "handling_unit", "verdict", "inspector", "evidence_ref", "created_at")
    list_filter = ("verdict", "warehouse")
    search_fields = ("id", "inspector", "notes", "evidence_ref")
    raw_id_fields = ("handling_unit",)


@admin.register(Notification)
class NotificationAdmin(admin.ModelAdmin):
    list_display = ("id", "warehouse", "severity", "title", "entity_type", "entity_id", "acknowledged", "acknowledged_by", "created_at")
    list_filter = ("severity", "acknowledged", "entity_type", "warehouse")
    search_fields = ("id", "dedupe_key", "title", "message")


@admin.register(SystemEvent)
class SystemEventAdmin(admin.ModelAdmin):
    list_display = ("id", "warehouse", "category", "severity", "origin", "title", "actor", "actor_role", "created_at")
    list_filter = ("category", "severity", "origin", "warehouse")
    search_fields = ("id", "title", "detail", "actor", "entity_ref")
    readonly_fields = ("created_at",)
