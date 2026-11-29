"""Django Admin configuration for audits, frozen snapshots, observations, findings, and reviews."""
from __future__ import annotations

from django.contrib import admin

from audits.models import AuditFinding, AuditSession, AuditSnapshot, FindingReview, StockObservation


@admin.register(AuditSession)
class AuditSessionAdmin(admin.ModelAdmin):
    list_display = ("id", "code", "warehouse", "mode", "status", "created_by", "started_at", "completed_at")
    list_filter = ("mode", "status", "warehouse")
    search_fields = ("id", "code", "created_by", "notes")


@admin.register(AuditSnapshot)
class AuditSnapshotAdmin(admin.ModelAdmin):
    list_display = ("id", "audit", "warehouse", "bin", "sku", "expected_quantity", "inventory_revision", "captured_at")
    list_filter = ("warehouse",)
    search_fields = ("id", "audit__code", "bin__code", "sku__code")
    raw_id_fields = ("audit", "bin", "sku")


@admin.register(StockObservation)
class StockObservationAdmin(admin.ModelAdmin):
    list_display = (
        "id",
        "audit",
        "warehouse",
        "event_id",
        "source",
        "origin",
        "bin",
        "sku",
        "observed_quantity",
        "actor",
        "observed_at",
    )
    list_filter = ("source", "origin", "warehouse")
    search_fields = ("id", "event_id", "actor", "handling_unit_code")
    raw_id_fields = ("audit", "bin", "sku")


@admin.register(AuditFinding)
class AuditFindingAdmin(admin.ModelAdmin):
    list_display = (
        "id",
        "audit",
        "warehouse",
        "bin",
        "sku",
        "finding_type",
        "severity",
        "state",
        "expected_quantity",
        "observed_quantity",
        "discrepancy",
        "priority_score",
        "detected_at",
    )
    list_filter = ("finding_type", "severity", "state", "origin", "warehouse")
    search_fields = ("id", "rule_id", "bin__code", "sku__code", "assigned_to")
    raw_id_fields = ("audit", "bin", "sku")


@admin.register(FindingReview)
class FindingReviewAdmin(admin.ModelAdmin):
    list_display = ("id", "finding", "action", "actor", "actor_role", "previous_state", "new_state", "created_at")
    list_filter = ("action", "actor_role", "new_state")
    search_fields = ("id", "actor", "notes")
    raw_id_fields = ("finding",)
