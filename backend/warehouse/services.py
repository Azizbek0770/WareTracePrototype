"""
Warehouse bundle serialization & read query service (exact contract match with WarehouseDetailBundle).
"""
from __future__ import annotations

from typing import Any

from audits.models import AuditFinding, AuditSession, FindingReview
from core.events import serialize_system_event
from core.utils import resolve_warehouse, to_iso
from robotics.models import RobotMission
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
from django.db.models import Count, Q


def serialize_warehouse(wh: Warehouse) -> dict[str, Any]:
    return {
        "id": wh.id,
        "code": wh.code,
        "name": wh.name,
        "facilityLocation": wh.facility_location,
        "widthMeters": wh.width_meters,
        "depthMeters": wh.depth_meters,
        "dockX": wh.dock_x,
        "dockZ": wh.dock_z,
        "createdAt": to_iso(wh.created_at),
    }


def serialize_findings_for_warehouse(warehouse_id: str, warehouse_code: str) -> list[dict[str, Any]]:
    reviews_qs = FindingReview.objects.filter(finding__warehouse_id=warehouse_id).order_by("created_at")
    reviews_by_finding: dict[str, list[dict[str, Any]]] = {}
    for rr in reviews_qs:
        reviews_by_finding.setdefault(rr.finding_id, []).append(
            {
                "id": rr.id,
                "findingId": rr.finding_id,
                "action": rr.action,
                "actor": rr.actor,
                "actorRole": rr.actor_role,
                "notes": rr.notes,
                "previousState": rr.previous_state,
                "newState": rr.new_state,
                "createdAt": to_iso(rr.created_at),
            }
        )

    findings = (
        AuditFinding.objects.filter(warehouse_id=warehouse_id)
        .select_related("audit", "bin", "sku")
        .order_by("-priority_score", "-detected_at")
    )
    return [
        {
            "id": f.id,
            "auditId": f.audit_id,
            "auditCode": f.audit.code,
            "ruleId": f.rule_id,
            "warehouseId": warehouse_id,
            "warehouseCode": warehouse_code,
            "binId": f.bin_id,
            "binCode": f.bin.code,
            "skuId": f.sku_id,
            "skuCode": f.sku.code,
            "skuName": f.sku.name,
            "handlingUnitCode": f.handling_unit_code,
            "expectedQuantity": f.expected_quantity,
            "observedQuantity": f.observed_quantity,
            "discrepancy": f.discrepancy,
            "findingType": f.finding_type,
            "severity": f.severity,
            "priorityScore": f.priority_score,
            "state": f.state,
            "source": f.source,
            "origin": f.origin,
            "observationEventId": f.observation_event_id,
            "deviceId": f.device_id,
            "assignedTo": f.assigned_to,
            "supportingTransactionIds": list(f.supporting_tx_ids_json or []),
            "suggestedSteps": list(f.suggested_steps_json or []),
            "detectedAt": to_iso(f.detected_at),
            "resolvedAt": to_iso(f.resolved_at),
            "reviews": reviews_by_finding.get(f.id, []),
        }
        for f in findings
    ]


def load_warehouse_bundle(warehouse_id_or_code: str) -> dict[str, Any] | None:
    wh = resolve_warehouse(warehouse_id_or_code)
    if not wh:
        return None

    wh_id = wh.id
    warehouse_dict = serialize_warehouse(wh)

    zones = [
        {
            "id": z.id,
            "warehouseId": wh_id,
            "code": z.code,
            "name": z.name,
            "zoneType": z.zone_type,
            "minX": z.min_x,
            "maxX": z.max_x,
            "minZ": z.min_z,
            "maxZ": z.max_z,
        }
        for z in Zone.objects.filter(warehouse_id=wh_id).order_by("code")
    ]

    racks = [
        {
            "id": r.id,
            "warehouseId": wh_id,
            "zoneId": r.zone_id,
            "code": r.code,
            "aisle": r.aisle,
            "posX": r.pos_x,
            "posZ": r.pos_z,
            "width": r.width,
            "depth": r.depth,
            "levels": r.levels,
            "facing": r.facing,
        }
        for r in Rack.objects.filter(warehouse_id=wh_id).order_by("code")
    ]

    bins = [
        {
            "id": b.id,
            "warehouseId": wh_id,
            "zoneId": b.zone_id,
            "rackId": b.rack_id,
            "code": b.code,
            "zoneCode": b.zone.code,
            "zoneType": b.zone.zone_type,
            "rackCode": b.rack.code,
            "aisle": b.aisle,
            "level": b.level,
            "bay": b.bay,
            "posX": b.pos_x,
            "posY": b.pos_y,
            "posZ": b.pos_z,
            "width": b.width,
            "height": b.height,
            "depth": b.depth,
            "standoffX": b.standoff_x,
            "standoffZ": b.standoff_z,
            "capacityUnits": b.capacity_units,
            "maxWeightKg": b.max_weight_kg,
            "isQuarantine": bool(b.is_quarantine),
        }
        for b in Bin.objects.filter(warehouse_id=wh_id).select_related("zone", "rack").order_by("code")
    ]

    skus = [
        {
            "id": s.id,
            "code": s.code,
            "name": s.name,
            "category": s.category,
            "barcode": s.barcode,
            "lengthCm": s.length_cm,
            "widthCm": s.width_cm,
            "heightCm": s.height_cm,
            "weightKg": s.weight_kg,
            "fragile": bool(s.fragile),
            "unitValueUsd": s.unit_value_usd,
        }
        for s in Sku.objects.all().order_by("code")
    ]

    inventory = [
        {
            "id": ei.id,
            "warehouseId": wh_id,
            "binId": ei.bin_id,
            "binCode": ei.bin.code,
            "skuId": ei.sku_id,
            "skuCode": ei.sku.code,
            "skuName": ei.sku.name,
            "expectedQuantity": ei.expected_quantity,
            "quarantinedQuantity": ei.quarantined_quantity,
            "revision": ei.revision,
            "lastCountedAt": to_iso(ei.last_counted_at),
            "updatedAt": to_iso(ei.updated_at),
        }
        for ei in ExpectedInventory.objects.filter(warehouse_id=wh_id)
        .select_related("bin", "sku")
        .order_by("bin__code", "sku__code")
    ]

    handling_units = [
        {
            "id": hu.id,
            "huCode": hu.hu_code,
            "barcode": hu.barcode,
            "warehouseId": wh_id,
            "binId": hu.bin_id,
            "binCode": hu.bin.code if hu.bin else None,
            "skuId": hu.sku_id,
            "skuCode": hu.sku.code,
            "skuName": hu.sku.name,
            "quantity": hu.quantity,
            "status": hu.status,
            "lotNumber": hu.lot_number,
            "receivedAt": to_iso(hu.received_at),
            "updatedAt": to_iso(hu.updated_at),
        }
        for hu in HandlingUnit.objects.filter(warehouse_id=wh_id)
        .select_related("bin", "sku")
        .order_by("-updated_at")
    ]

    transactions = [
        {
            "id": t.id,
            "warehouseId": wh_id,
            "binId": t.bin_id,
            "binCode": t.bin.code if t.bin else None,
            "skuId": t.sku_id,
            "skuCode": t.sku.code,
            "handlingUnitId": t.handling_unit_id,
            "transactionType": t.transaction_type,
            "quantityDelta": t.quantity_delta,
            "previousRevision": t.previous_revision,
            "newRevision": t.new_revision,
            "actor": t.actor,
            "reason": t.reason,
            "origin": t.origin,
            "createdAt": to_iso(t.created_at),
        }
        for t in InventoryTransaction.objects.filter(warehouse_id=wh_id)
        .select_related("bin", "sku")
        .order_by("-created_at")[:80]
    ]

    inspections = [
        {
            "id": i.id,
            "warehouseId": wh_id,
            "handlingUnitId": i.handling_unit_id,
            "huCode": i.handling_unit.hu_code,
            "skuCode": i.handling_unit.sku.code,
            "binCode": i.handling_unit.bin.code if i.handling_unit.bin else None,
            "verdict": i.verdict,
            "checklist": i.checklist_json,
            "notes": i.notes,
            "evidenceRef": i.evidence_ref,
            "inspector": i.inspector,
            "createdAt": to_iso(i.created_at),
        }
        for i in InspectionRecord.objects.filter(warehouse_id=wh_id)
        .select_related("handling_unit__sku", "handling_unit__bin")
        .order_by("-created_at")
    ]

    audits_qs = (
        AuditSession.objects.filter(warehouse_id=wh_id)
        .annotate(
            snapshot_count=Count("snapshots", distinct=True),
            observation_count=Count("observations", distinct=True),
            finding_count=Count("findings", distinct=True),
            open_finding_count=Count(
                "findings",
                filter=Q(findings__state__in=["OPEN", "IN_REVIEW", "ESCALATED"]),
                distinct=True,
            ),
        )
        .order_by("-started_at")
    )
    audits = [
        {
            "id": a.id,
            "code": a.code,
            "warehouseId": wh_id,
            "warehouseCode": wh.code,
            "mode": a.mode,
            "status": a.status,
            "scopeBinIds": list(a.scope_bin_ids_json or []),
            "createdBy": a.created_by,
            "notes": a.notes,
            "startedAt": to_iso(a.started_at),
            "completedAt": to_iso(a.completed_at),
            "snapshotCount": a.snapshot_count,
            "observationCount": a.observation_count,
            "findingCount": a.finding_count,
            "openFindingCount": a.open_finding_count,
        }
        for a in audits_qs
    ]

    findings = serialize_findings_for_warehouse(wh_id, wh.code)

    missions = [
        {
            "id": m.id,
            "code": m.code,
            "warehouseId": wh_id,
            "auditId": m.audit_id,
            "robotId": m.robot_id,
            "targetBinId": m.target_bin_id,
            "targetBinCode": m.target_bin.code,
            "state": m.state,
            "waypoints": list(m.waypoints_json or []),
            "travelDistanceMeters": m.travel_distance_meters,
            "elapsedSeconds": m.elapsed_seconds,
            "mastHeightMeters": m.mast_height_meters,
            "simulatedObservation": m.simulated_observation_json,
            "createdBy": m.created_by,
            "createdAt": to_iso(m.created_at),
            "updatedAt": to_iso(m.updated_at),
        }
        for m in RobotMission.objects.filter(warehouse_id=wh_id).select_related("target_bin").order_by("-created_at")[:30]
    ]

    notifications = [
        {
            "id": n.id,
            "warehouseId": wh_id,
            "dedupeKey": n.dedupe_key,
            "severity": n.severity,
            "title": n.title,
            "message": n.message,
            "entityType": n.entity_type,
            "entityId": n.entity_id,
            "acknowledged": bool(n.acknowledged),
            "acknowledgedBy": n.acknowledged_by,
            "createdAt": to_iso(n.created_at),
        }
        for n in Notification.objects.filter(warehouse_id=wh_id).order_by("-created_at")[:40]
    ]

    recent_events = [
        serialize_system_event(ev)
        for ev in SystemEvent.objects.filter(Q(warehouse_id=wh_id) | Q(warehouse_id__isnull=True))
        .select_related("warehouse")
        .order_by("-created_at")[:40]
    ]

    return {
        "warehouse": warehouse_dict,
        "zones": zones,
        "racks": racks,
        "bins": bins,
        "skus": skus,
        "inventory": inventory,
        "handlingUnits": handling_units,
        "transactions": transactions,
        "inspections": inspections,
        "audits": audits,
        "findings": findings,
        "missions": missions,
        "notifications": notifications,
        "recentEvents": recent_events,
    }
