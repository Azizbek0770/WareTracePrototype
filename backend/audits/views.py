"""
Audits, snapshots, observation events, CSV batch import, deterministic reconciliation,
supervisor finding reviews, and explicit authorized adjustments.
"""
from __future__ import annotations

import random
import time

from django.db import transaction
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from audits.models import AuditFinding, AuditSession, AuditSnapshot, FindingReview, StockObservation
from audits.reconciliation import is_valid_state_transition, run_deterministic_reconciliation
from core.auth import IsAuthenticatedOperator, get_active_session, require_roles
from core.events import record_system_event
from core.exceptions import WaretraceApiError
from core.realtime import emit_warehouse_ws_event, notify_warehouse_change
from core.utils import new_id, parse_iso, to_iso, utc_now
from warehouse.models import Bin, ExpectedInventory, InventoryTransaction, Notification, Sku
from warehouse.services import load_warehouse_bundle, serialize_findings_for_warehouse

VALID_OBSERVATION_SOURCES = {
    "MANUAL_COUNT",
    "HANDHELD_SCANNER",
    "CSV_IMPORT",
    "SIMULATED_AMR",
}
VALID_REVIEW_ACTIONS = {
    "ACKNOWLEDGE",
    "ASSIGN_INVESTIGATOR",
    "REQUEST_RECOUNT",
    "APPROVE_ADJUSTMENT_PROPOSAL",
    "ESCALATE_SUPERVISOR",
    "MARK_RESOLVED",
    "DISMISS_FALSE_POSITIVE",
}
SUPERVISOR_REVIEW_ACTIONS = {
    "APPROVE_ADJUSTMENT_PROPOSAL",
    "MARK_RESOLVED",
    "DISMISS_FALSE_POSITIVE",
}


class AuditCreateView(APIView):
    permission_classes = [IsAuthenticatedOperator]

    def post(self, request: Request) -> Response:
        session = get_active_session(request)
        assert session is not None
        body = request.data if isinstance(request.data, dict) else {}
        warehouse_id = str(body.get("warehouseId") or "")
        bundle = load_warehouse_bundle(warehouse_id)
        if not bundle:
            raise WaretraceApiError(f'Warehouse "{warehouse_id}" not found.', status_code=404)

        audit_mode = "LIVE" if body.get("mode") == "LIVE" else "SIMULATED"
        raw_scope = body.get("scopeBinIds")
        requested_bins = [str(x) for x in raw_scope] if isinstance(raw_scope, list) else []
        valid_bin_ids = {b["id"] for b in bundle["bins"]}
        for b_id in requested_bins:
            if b_id not in valid_bin_ids:
                raise WaretraceApiError(
                    f'Unknown bin UUID "{b_id}" for warehouse {bundle["warehouse"]["code"]}.',
                    status_code=400,
                )

        now = utc_now()
        audit_id = new_id("aud")
        audit_code = f"AUD-{'SIM' if audit_mode == 'SIMULATED' else 'LIVE'}-{random.randint(1000, 9999)}"
        target_inventory = (
            [inv for inv in bundle["inventory"] if inv["binId"] in requested_bins]
            if requested_bins
            else [inv for inv in bundle["inventory"] if inv["expectedQuantity"] > 0]
        )

        wh_id = bundle["warehouse"]["id"]
        notes = str(body.get("notes") or f"{audit_mode} audit session")

        with transaction.atomic():
            audit = AuditSession.objects.create(
                id=audit_id,
                code=audit_code,
                warehouse_id=wh_id,
                mode=audit_mode,
                status="ACTIVE",
                scope_bin_ids_json=requested_bins,
                created_by=session.actor,
                notes=notes,
                started_at=now,
                completed_at=None,
            )
            AuditSnapshot.objects.bulk_create(
                [
                    AuditSnapshot(
                        id=new_id("snap"),
                        audit=audit,
                        warehouse_id=wh_id,
                        bin_id=rec["binId"],
                        sku_id=rec["skuId"],
                        expected_quantity=rec["expectedQuantity"],
                        inventory_revision=rec["revision"],
                        captured_at=now,
                    )
                    for rec in target_inventory
                ]
            )

        record_system_event(
            warehouse_id=wh_id,
            category="AUDIT_EVENT",
            severity="INFO",
            title=f"Audit Session Opened ({audit_code})",
            detail=f"{audit_mode} audit snapshotted {len(target_inventory)} expected stock position(s) without mutating baseline.",
            actor=session.actor,
            actor_role=session.role,
            entity_ref=audit_code,
            origin=audit_mode,
            sap_object="API_PHYSICAL_INVENTORY_DOC",
        )
        notify_warehouse_change(wh_id, "audit.created", ["audits"])

        return Response(
            {
                "id": audit_id,
                "code": audit_code,
                "warehouseId": wh_id,
                "mode": audit_mode,
                "snapshotCount": len(target_inventory),
                "startedAt": to_iso(now),
            },
            status=201,
        )


class AuditDetailView(APIView):
    def get(self, _request: Request, audit_id: str) -> Response:
        audit = AuditSession.objects.filter(id=audit_id).first()
        if not audit:
            raise WaretraceApiError(f'Audit session "{audit_id}" not found.', status_code=404)

        snapshots = [
            {
                "id": s.id,
                "auditId": s.audit_id,
                "warehouseId": s.warehouse_id,
                "binId": s.bin_id,
                "binCode": s.bin.code,
                "skuId": s.sku_id,
                "skuCode": s.sku.code,
                "expectedQuantity": s.expected_quantity,
                "inventoryRevision": s.inventory_revision,
                "capturedAt": to_iso(s.captured_at),
            }
            for s in AuditSnapshot.objects.filter(audit_id=audit.id)
            .select_related("bin", "sku")
            .order_by("bin__code", "sku__code")
        ]

        observations = [
            {
                "id": o.id,
                "auditId": o.audit_id,
                "warehouseId": o.warehouse_id,
                "eventId": o.event_id,
                "source": o.source,
                "deviceId": o.device_id,
                "binId": o.bin_id,
                "binCode": o.bin.code,
                "skuId": o.sku_id,
                "skuCode": o.sku.code,
                "observedQuantity": o.observed_quantity,
                "actor": o.actor,
                "handlingUnitCode": o.handling_unit_code,
                "observedAt": to_iso(o.observed_at),
                "notes": o.notes,
                "origin": o.origin,
            }
            for o in StockObservation.objects.filter(audit_id=audit.id)
            .select_related("bin", "sku")
            .order_by("-observed_at")
        ]

        return Response(
            {
                "audit": {
                    "id": audit.id,
                    "code": audit.code,
                    "warehouseId": audit.warehouse_id,
                    "mode": audit.mode,
                    "status": audit.status,
                    "scopeBinIds": list(audit.scope_bin_ids_json or []),
                    "createdBy": audit.created_by,
                    "notes": audit.notes,
                    "startedAt": to_iso(audit.started_at),
                    "completedAt": to_iso(audit.completed_at),
                },
                "snapshots": snapshots,
                "observations": observations,
            }
        )


class ObservationEventCreateView(APIView):
    permission_classes = [IsAuthenticatedOperator]

    def post(self, request: Request, audit_id: str) -> Response:
        session = get_active_session(request)
        assert session is not None
        audit = AuditSession.objects.filter(id=audit_id).first()
        if not audit:
            raise WaretraceApiError(f'Audit "{audit_id}" not found.', status_code=404)
        if audit.status == "CLOSED":
            raise WaretraceApiError("Cannot submit observation to a closed audit session.", status_code=409)

        body = request.data if isinstance(request.data, dict) else {}
        source = str(body.get("source") or "").upper()
        if source not in VALID_OBSERVATION_SOURCES:
            raise WaretraceApiError(f'Unsupported observation source "{body.get("source")}".', status_code=400)

        event_id = str(body.get("event_id") or body.get("eventId") or "").strip()
        if not event_id:
            raise WaretraceApiError("Unique event_id is required to prevent duplicate submissions.", status_code=400)

        bin_key = str(body.get("bin_id") or body.get("binId") or "").strip()
        sku_key = str(body.get("sku_id") or body.get("skuId") or "").strip()
        raw_qty = body.get("observed_quantity") if "observed_quantity" in body else body.get("observedQuantity")
        try:
            is_int = isinstance(raw_qty, int) or (isinstance(raw_qty, float) and raw_qty.is_integer()) or (isinstance(raw_qty, str) and raw_qty.strip().lstrip("-").isdigit())
            observed_qty = int(raw_qty)
        except Exception:
            is_int = False
            observed_qty = -1
        if not is_int or observed_qty < 0:
            raise WaretraceApiError("observed_quantity must be a non-negative integer.", status_code=400)

        wh_id = audit.warehouse_id
        bin_obj = Bin.objects.filter(warehouse_id=wh_id).filter(id=bin_key).first() or Bin.objects.filter(
            warehouse_id=wh_id, code=bin_key
        ).first()
        if not bin_obj:
            raise WaretraceApiError(f'Bin "{bin_key}" does not exist in this audit\'s warehouse.', status_code=404)

        sku_obj = Sku.objects.filter(id=sku_key).first() or Sku.objects.filter(code=sku_key).first()
        if not sku_obj:
            raise WaretraceApiError(f'SKU "{sku_key}" not found.', status_code=404)

        dup = StockObservation.objects.filter(event_id=event_id).first()
        if dup:
            raise WaretraceApiError(
                f'Duplicate observation event_id "{event_id}" already recorded (observation {dup.id}).',
                status_code=409,
            )

        obs_id = new_id("obs")
        observed_at = parse_iso(str(body.get("timestamp") or body.get("observed_at") or "")) or utc_now()
        origin = "SIMULATED" if (source == "SIMULATED_AMR" or audit.mode == "SIMULATED") else "LIVE"
        actor = str(body.get("actor") or session.actor)
        device_raw = body.get("device_id") if "device_id" in body else body.get("deviceId")
        device_id = str(device_raw) if device_raw else None
        hu_raw = body.get("handling_unit_code") if "handling_unit_code" in body else body.get("handlingUnitCode")
        hu_code = str(hu_raw) if hu_raw else None
        notes = str(body["notes"]) if body.get("notes") else None

        StockObservation.objects.create(
            id=obs_id,
            audit=audit,
            warehouse_id=wh_id,
            event_id=event_id,
            source=source,
            device_id=device_id,
            bin=bin_obj,
            sku=sku_obj,
            observed_quantity=observed_qty,
            actor=actor,
            handling_unit_code=hu_code,
            observed_at=observed_at,
            notes=notes,
            origin=origin,
        )

        record_system_event(
            warehouse_id=wh_id,
            category="OBSERVATION",
            severity="INFO",
            title=f"Observation Ingested — {bin_obj.code} · {sku_obj.code} (Qty {observed_qty})",
            detail=f"{source} ({origin}) event {event_id} persisted via Audit API. Expected inventory untouched.",
            actor=actor,
            actor_role=session.role,
            entity_ref=bin_obj.code,
            origin=origin,
            sap_object="API_PHYSICAL_INVENTORY_DOC",
        )
        notify_warehouse_change(wh_id, "observation.ingested", ["audits"], {"auditId": audit.id})

        return Response(
            {
                "id": obs_id,
                "auditId": audit.id,
                "eventId": event_id,
                "source": source,
                "origin": origin,
                "binId": bin_obj.id,
                "binCode": bin_obj.code,
                "skuId": sku_obj.id,
                "skuCode": sku_obj.code,
                "observedQuantity": observed_qty,
                "actor": actor,
                "expectedInventoryMutated": False,
            },
            status=201,
        )


class ObservationCsvImportView(APIView):
    permission_classes = [IsAuthenticatedOperator]

    def post(self, request: Request, audit_id: str) -> Response:
        session = get_active_session(request)
        assert session is not None
        audit = AuditSession.objects.filter(id=audit_id).first()
        if not audit:
            raise WaretraceApiError("Audit not found.", status_code=404)
        if audit.status == "CLOSED":
            raise WaretraceApiError("Cannot import observations into a closed audit session.", status_code=409)

        body = request.data if isinstance(request.data, dict) else {}
        csv_text = str(body.get("csv") or "").strip()
        if not csv_text:
            raise WaretraceApiError("CSV content is empty.", status_code=400)

        lines = [l.strip() for l in csv_text.splitlines() if l.strip()]
        if len(lines) < 2:
            raise WaretraceApiError(
                "CSV must include header row (bin_code,sku_code,observed_quantity[,handling_unit_code]) and at least one data row.",
                status_code=400,
            )

        wh_id = audit.warehouse_id
        bins_by_code = {b.code: b for b in Bin.objects.filter(warehouse_id=wh_id)}
        skus_by_code = {s.code: s for s in Sku.objects.all()}
        now = utc_now()
        ts_ms = int(now.timestamp() * 1000)

        inserted: list[str] = []
        errors: list[str] = []
        to_create: list[StockObservation] = []

        for idx in range(1, len(lines)):
            cols = [c.strip() for c in lines[idx].split(",")]
            bin_code = cols[0] if len(cols) > 0 else ""
            sku_code = cols[1] if len(cols) > 1 else ""
            qty_str = cols[2] if len(cols) > 2 else ""
            hu_code = cols[3] if len(cols) > 3 and cols[3] else None
            try:
                qty = int(qty_str)
                valid_qty = qty >= 0
            except Exception:
                qty = -1
                valid_qty = False

            if not bin_code or not sku_code or not valid_qty:
                errors.append(f'Line {idx + 1}: invalid format "{lines[idx]}".')
                continue
            b = bins_by_code.get(bin_code)
            s = skus_by_code.get(sku_code)
            if not b or not s:
                errors.append(f'Line {idx + 1}: unknown bin "{bin_code}" or SKU "{sku_code}".')
                continue

            obs_id = new_id("obs")
            event_id = f"csv-{audit.id}-{bin_code}-{sku_code}-{ts_ms}-{idx}"
            to_create.append(
                StockObservation(
                    id=obs_id,
                    audit=audit,
                    warehouse_id=wh_id,
                    event_id=event_id,
                    source="CSV_IMPORT",
                    device_id="CSV-BATCH",
                    bin=b,
                    sku=s,
                    observed_quantity=qty,
                    actor=session.actor,
                    handling_unit_code=hu_code,
                    observed_at=now,
                    notes="Imported via CSV batch",
                    origin="SIMULATED" if audit.mode == "SIMULATED" else "LIVE",
                )
            )
            inserted.append(obs_id)

        if to_create:
            with transaction.atomic():
                StockObservation.objects.bulk_create(to_create)
            notify_warehouse_change(wh_id, "observation.csv_imported", ["audits"], {"auditId": audit.id})

        return Response({"importedCount": len(inserted), "errors": errors}, status=201)


class AuditCompareView(APIView):
    permission_classes = [IsAuthenticatedOperator]

    def post(self, request: Request, audit_id: str) -> Response:
        session = get_active_session(request)
        audit = AuditSession.objects.filter(id=audit_id).first()
        if not audit:
            raise WaretraceApiError(f'Audit "{audit_id}" not found.', status_code=404)

        wh_id = audit.warehouse_id
        bundle = load_warehouse_bundle(wh_id)
        if not bundle:
            raise WaretraceApiError("Warehouse not found.", status_code=404)

        snapshots = [
            {
                "id": s.id,
                "auditId": s.audit_id,
                "warehouseId": wh_id,
                "binId": s.bin_id,
                "binCode": s.bin.code,
                "skuId": s.sku_id,
                "skuCode": s.sku.code,
                "expectedQuantity": s.expected_quantity,
                "inventoryRevision": s.inventory_revision,
                "capturedAt": to_iso(s.captured_at),
            }
            for s in AuditSnapshot.objects.filter(audit_id=audit.id).select_related("bin", "sku")
        ]

        observations = [
            {
                "id": o.id,
                "auditId": o.audit_id,
                "warehouseId": wh_id,
                "eventId": o.event_id,
                "source": o.source,
                "deviceId": o.device_id,
                "binId": o.bin_id,
                "binCode": o.bin.code,
                "skuId": o.sku_id,
                "skuCode": o.sku.code,
                "observedQuantity": o.observed_quantity,
                "actor": o.actor,
                "handlingUnitCode": o.handling_unit_code,
                "observedAt": to_iso(o.observed_at),
                "notes": o.notes,
                "origin": o.origin,
            }
            for o in StockObservation.objects.filter(audit_id=audit.id).select_related("bin", "sku")
        ]

        tx_by_bin_sku: dict[str, list[str]] = {}
        for t in bundle["transactions"]:
            if not t["binId"]:
                continue
            key = f"{t['binId']}::{t['skuId']}"
            lst = tx_by_bin_sku.setdefault(key, [])
            if len(lst) < 5:
                lst.append(t["id"])

        sku_names_by_id = {s["id"]: s["name"] for s in bundle["skus"]}

        now = utc_now()
        t0 = time.perf_counter()
        summary = run_deterministic_reconciliation(
            audit_mode=audit.mode,
            scope_bin_ids=list(audit.scope_bin_ids_json or []),
            snapshots=snapshots,
            observations=observations,
            current_inventory=bundle["inventory"],
            handling_units=bundle["handlingUnits"],
            recent_transactions_by_bin_sku=tx_by_bin_sku,
            sku_names_by_id=sku_names_by_id,
        )
        elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)

        with transaction.atomic():
            for draft in summary.findings:
                existing = AuditFinding.objects.filter(
                    audit_id=audit.id,
                    bin_id=draft["binId"],
                    sku_id=draft["skuId"],
                    finding_type=draft["findingType"],
                ).first()

                if existing:
                    if existing.state == "OPEN":
                        existing.expected_quantity = draft["expectedQuantity"]
                        existing.observed_quantity = draft["observedQuantity"]
                        existing.discrepancy = draft["discrepancy"]
                        existing.severity = draft["severity"]
                        existing.priority_score = draft["priorityScore"]
                        existing.source = draft["source"]
                        existing.observation_event_id = draft["observationEventId"]
                        existing.device_id = draft["deviceId"]
                        existing.supporting_tx_ids_json = draft["supportingTransactionIds"]
                        existing.suggested_steps_json = draft["suggestedSteps"]
                        existing.save()
                else:
                    finding_id = new_id("fnd")
                    AuditFinding.objects.create(
                        id=finding_id,
                        audit=audit,
                        rule_id=draft["ruleId"],
                        warehouse_id=wh_id,
                        bin_id=draft["binId"],
                        sku_id=draft["skuId"],
                        handling_unit_code=draft["handlingUnitCode"],
                        expected_quantity=draft["expectedQuantity"],
                        observed_quantity=draft["observedQuantity"],
                        discrepancy=draft["discrepancy"],
                        finding_type=draft["findingType"],
                        severity=draft["severity"],
                        priority_score=draft["priorityScore"],
                        state="OPEN",
                        source=draft["source"],
                        origin=draft["origin"],
                        observation_event_id=draft["observationEventId"],
                        device_id=draft["deviceId"],
                        assigned_to=None,
                        supporting_tx_ids_json=draft["supportingTransactionIds"],
                        suggested_steps_json=draft["suggestedSteps"],
                        detected_at=now,
                        resolved_at=None,
                    )
                    if draft["findingType"] != "INCOMPLETE_COVERAGE":
                        dedupe = f"finding:{audit.id}:{draft['binId']}:{draft['skuId']}:{draft['findingType']}"
                        notif, created = Notification.objects.get_or_create(
                            dedupe_key=dedupe,
                            defaults={
                                "id": new_id("notif"),
                                "warehouse_id": wh_id,
                                "severity": draft["severity"],
                                "title": f"{draft['findingType']} at Bin {draft['binCode']} ({draft['skuCode']})",
                                "message": (
                                    f"Expected {draft['expectedQuantity']}, observed "
                                    f"{draft['observedQuantity'] if draft['observedQuantity'] is not None else 'N/A'} "
                                    f"({draft['source']} · {draft['origin']}). Variance "
                                    f"{draft['discrepancy'] if draft['discrepancy'] is not None else 'N/A'}."
                                ),
                                "entity_type": "FINDING",
                                "entity_id": finding_id,
                                "acknowledged": False,
                                "created_at": now,
                            },
                        )
                        if created:
                            emit_warehouse_ws_event(wh_id, "notification.created", {"notificationId": notif.id})

            if audit.status == "ACTIVE":
                audit.status = "COMPARED"
                audit.save(update_fields=["status"])

        audit_findings = [
            f
            for f in serialize_findings_for_warehouse(wh_id, bundle["warehouse"]["code"])
            if f["auditId"] == audit.id
        ]

        record_system_event(
            warehouse_id=wh_id,
            category="AUDIT_EVENT",
            severity="WARNING" if (summary.shortage_count > 0 or summary.excess_count > 0) else "INFO",
            title=f"Deterministic Reconciliation Completed ({audit.code})",
            detail=f"Compared {summary.observed_positions}/{summary.scoped_positions} scoped position(s): {summary.shortage_count} shortage(s), {summary.excess_count} excess(es), {summary.match_count} match(es).",
            actor=session.actor if session else "System",
            actor_role=session.role if session else "SUPERVISOR",
            entity_ref=audit.code,
            origin="LIVE" if audit.mode == "LIVE" else "SIMULATED",
            sap_object="MI07 / /SCWM/DIFF_ANALYZER",
        )
        notify_warehouse_change(wh_id, "audit.compared", ["audits", "findings", "notifications"], {"auditId": audit.id})

        return Response(
            {
                "auditId": audit.id,
                "reconciliationMs": elapsed_ms,
                "observedPositions": summary.observed_positions,
                "scopedPositions": summary.scoped_positions,
                "coverageRatio": summary.coverage_ratio,
                "shortageCount": summary.shortage_count,
                "excessCount": summary.excess_count,
                "matchCount": summary.match_count,
                "findings": audit_findings,
                "expectedInventoryMutated": False,
            }
        )


class FindingReviewCreateView(APIView):
    permission_classes = [IsAuthenticatedOperator]

    def post(self, request: Request, finding_id: str) -> Response:
        session = get_active_session(request)
        assert session is not None
        finding = AuditFinding.objects.filter(id=finding_id).first()
        if not finding:
            raise WaretraceApiError(f'Finding "{finding_id}" not found.', status_code=404)

        body = request.data if isinstance(request.data, dict) else {}
        action = str(body.get("action") or "")
        notes = str(body.get("notes") or "").strip()
        assigned_to = body.get("assignedTo")
        expected_current_state = body.get("expectedCurrentState")

        if action not in VALID_REVIEW_ACTIONS:
            raise WaretraceApiError(f'Invalid review action "{action}".', status_code=400)

        if action in SUPERVISOR_REVIEW_ACTIONS and session.role == "OPERATOR":
            raise WaretraceApiError(
                f"Action {action} requires SUPERVISOR or ADMIN role. Switch to Supervisor role to finalize resolutions.",
                status_code=403,
            )

        current_state = finding.state
        if expected_current_state and expected_current_state != current_state:
            raise WaretraceApiError(
                f"Concurrent review conflict: finding state changed to {current_state}. Refresh before submitting.",
                status_code=409,
            )

        transition = is_valid_state_transition(current_state, action)
        if not transition["valid"]:
            raise WaretraceApiError(str(transition.get("reason") or "Invalid state transition."), status_code=409)

        if len(notes) < 3:
            raise WaretraceApiError("Provide investigation or decision notes (at least 3 characters).", status_code=400)

        now = utc_now()
        review_id = new_id("rev")
        next_state = transition["nextState"]
        resolved_at = now if next_state in {"RESOLVED", "DISMISSED"} else finding.resolved_at
        next_assignee = (
            str(assigned_to)
            if action == "ASSIGN_INVESTIGATOR" and assigned_to
            else (finding.assigned_to or session.actor)
        )

        with transaction.atomic():
            FindingReview.objects.create(
                id=review_id,
                finding=finding,
                action=action,
                actor=session.actor,
                actor_role=session.role,
                notes=notes,
                previous_state=current_state,
                new_state=next_state,
                created_at=now,
            )
            finding.state = next_state
            finding.assigned_to = next_assignee
            finding.resolved_at = resolved_at
            finding.save(update_fields=["state", "assigned_to", "resolved_at"])

        record_system_event(
            warehouse_id=finding.warehouse_id,
            category="AUDIT_EVENT",
            severity="INFO",
            title=f"Supervisor Review: {action} ({current_state} → {next_state})",
            detail=f'{session.actor} ({session.role}) logged review decision: "{notes[:120]}"',
            actor=session.actor,
            actor_role=session.role,
            entity_ref=finding.id,
            origin="LIVE" if finding.origin == "LIVE" else "SIMULATED",
            sap_object="/SCWM/DIFF_ANALYZER",
        )
        notify_warehouse_change(finding.warehouse_id, "finding.reviewed", ["findings", "audits"], {"findingId": finding.id})

        return Response(
            {
                "id": review_id,
                "findingId": finding.id,
                "previousState": current_state,
                "newState": next_state,
                "expectedInventoryMutated": False,
                "note": "Review recorded in append-only decision history. Expected stock remains unchanged unless an explicit authorized adjustment is posted.",
            },
            status=201,
        )


class FindingAuthorizedAdjustmentView(APIView):
    permission_classes = [IsAuthenticatedOperator, require_roles(["SUPERVISOR", "ADMIN"])]

    def post(self, request: Request, finding_id: str) -> Response:
        session = get_active_session(request)
        assert session is not None
        finding = AuditFinding.objects.filter(id=finding_id).first()
        if not finding:
            raise WaretraceApiError("Finding not found.", status_code=404)
        if finding.origin == "SIMULATED":
            raise WaretraceApiError(
                "Simulated audit findings cannot directly rewrite LIVE expected inventory. Conduct a physical recount in a LIVE audit first.",
                status_code=400,
            )

        body = request.data if isinstance(request.data, dict) else {}
        reason = str(body.get("reason") or "").strip()
        if len(reason) < 5:
            raise WaretraceApiError("Explicit authorization reason (min 5 characters) is required.", status_code=400)
        if finding.observed_quantity is None:
            raise WaretraceApiError("Cannot adjust inventory from an incomplete coverage finding.", status_code=400)

        now = utc_now()
        with transaction.atomic():
            inv = (
                ExpectedInventory.objects.select_for_update()
                .filter(warehouse_id=finding.warehouse_id, bin_id=finding.bin_id, sku_id=finding.sku_id)
                .first()
            )
            if not inv:
                raise WaretraceApiError("Matching expected inventory record not found.", status_code=404)

            prev_qty = inv.expected_quantity
            prev_rev = inv.revision
            new_qty = int(finding.observed_quantity)
            delta = new_qty - prev_qty
            new_rev = prev_rev + 1

            inv.expected_quantity = new_qty
            inv.revision = new_rev
            inv.last_counted_at = now
            inv.updated_at = now
            inv.save(update_fields=["expected_quantity", "revision", "last_counted_at", "updated_at"])

            InventoryTransaction.objects.create(
                id=new_id("tx"),
                warehouse_id=finding.warehouse_id,
                bin_id=finding.bin_id,
                sku_id=finding.sku_id,
                handling_unit_id=None,
                transaction_type="AUTHORIZED_ADJUSTMENT",
                quantity_delta=delta,
                previous_revision=prev_rev,
                new_revision=new_rev,
                actor=session.actor,
                reason=f"Authorized adjustment for finding {finding.id}: {reason}",
                origin="LIVE",
                created_at=now,
            )

        record_system_event(
            warehouse_id=finding.warehouse_id,
            category="AUDIT_EVENT",
            severity="WARNING",
            title=f"Authorized Stock Adjustment ({prev_qty} → {new_qty})",
            detail=f"{session.actor} posted explicit supervisor adjustment for finding {finding.id}: {reason}",
            actor=session.actor,
            actor_role=session.role,
            entity_ref=finding.id,
            origin="LIVE",
            sap_object="API_PHYSICAL_INVENTORY_DOC",
        )
        notify_warehouse_change(finding.warehouse_id, "inventory.adjusted", ["inventory", "transactions", "findings"])

        return Response(
            {
                "ok": True,
                "previousQuantity": prev_qty,
                "newQuantity": new_qty,
                "newRevision": new_rev,
            }
        )
