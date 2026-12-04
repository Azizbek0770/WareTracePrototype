"""
Warehouse REST API views: events, warehouses/bundle, receiving, inspections, transfers, analytics, notifications, demo reset.
"""
from __future__ import annotations

import math
import random
from typing import Any

from django.db import IntegrityError, transaction
from django.db.models import Q
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from core.auth import IsAuthenticatedOperator, get_active_session, require_roles
from core.events import record_system_event, serialize_system_event
from core.exceptions import WaretraceApiError
from core.realtime import emit_warehouse_ws_event, notify_warehouse_change
from core.utils import new_id, parse_iso, resolve_warehouse, utc_now
from knowledge.models import KbQuery
from warehouse.models import (
    ExpectedInventory,
    HandlingUnit,
    InspectionRecord,
    InventoryTransaction,
    Notification,
    SystemEvent,
    Warehouse,
)
from warehouse.seed import reset_demo_database, seed_if_empty
from warehouse.services import load_warehouse_bundle, serialize_warehouse


def _upsert_expected_inventory(
    *,
    warehouse_id: str,
    bin_id: str,
    sku_id: str,
    delta: int,
    quarantine: bool,
    now,
) -> tuple[int, int]:
    existing = (
        ExpectedInventory.objects.select_for_update()
        .filter(warehouse_id=warehouse_id, bin_id=bin_id, sku_id=sku_id)
        .first()
    )
    prev_rev = existing.revision if existing else 0
    new_rev = prev_rev + 1

    if existing:
        if quarantine:
            existing.quarantined_quantity = max(0, existing.quarantined_quantity + delta)
        else:
            existing.expected_quantity = max(0, existing.expected_quantity + delta)
        existing.revision = new_rev
        existing.updated_at = now
        existing.save(update_fields=["quarantined_quantity" if quarantine else "expected_quantity", "revision", "updated_at"])
    else:
        ExpectedInventory.objects.create(
            id=new_id("inv"),
            warehouse_id=warehouse_id,
            bin_id=bin_id,
            sku_id=sku_id,
            expected_quantity=0 if quarantine else max(0, delta),
            quarantined_quantity=max(0, delta) if quarantine else 0,
            revision=1,
            last_counted_at=None,
            updated_at=now,
        )
    return prev_rev, new_rev


class EventListView(APIView):
    def get(self, request: Request) -> Response:
        seed_if_empty()
        raw_wh = (request.query_params.get("warehouseId") or "").strip() or None
        raw_cat = (request.query_params.get("category") or "").strip() or None
        try:
            limit = max(5, min(100, int(request.query_params.get("limit") or 50)))
        except ValueError:
            limit = 50

        qs = SystemEvent.objects.select_related("warehouse").all()
        if raw_wh:
            wh = resolve_warehouse(raw_wh)
            wh_id = wh.id if wh else raw_wh
            qs = qs.filter(Q(warehouse_id=wh_id) | Q(warehouse_id__isnull=True))
        if raw_cat and raw_cat != "ALL":
            qs = qs.filter(category=raw_cat)

        rows = qs.order_by("-created_at")[:limit]
        return Response([serialize_system_event(ev) for ev in rows])


class WarehouseListView(APIView):
    def get(self, _request: Request) -> Response:
        seed_if_empty()
        rows = Warehouse.objects.all().order_by("code")
        return Response([serialize_warehouse(w) for w in rows])


class WarehouseBundleView(APIView):
    def get(self, _request: Request, warehouse_id: str) -> Response:
        seed_if_empty()
        bundle = load_warehouse_bundle(warehouse_id)
        if not bundle:
            raise WaretraceApiError(f'Warehouse "{warehouse_id}" not found.', status_code=404)
        return Response(bundle)


class ReceivingLookupView(APIView):
    def post(self, request: Request, warehouse_id: str) -> Response:
        bundle = load_warehouse_bundle(warehouse_id)
        if not bundle:
            raise WaretraceApiError("Warehouse not found.", status_code=404)

        body = request.data if isinstance(request.data, dict) else {}
        raw_code = str(body.get("code") or "").strip()
        if not raw_code:
            raise WaretraceApiError(
                "Enter a barcode, QR identifier, HU code, SKU code, or bin code.",
                status_code=400,
            )

        upper = raw_code.upper()
        hu = next(
            (h for h in bundle["handlingUnits"] if h["huCode"].upper() == upper or h["barcode"].upper() == upper),
            None,
        )
        sku = next(
            (s for s in bundle["skus"] if s["code"].upper() == upper or s["barcode"].upper() == upper),
            None,
        )
        b = next(
            (x for x in bundle["bins"] if x["code"].upper() == upper or x["id"] == raw_code),
            None,
        )
        if not hu and not sku and not b:
            raise WaretraceApiError(
                f'No registered handling unit, SKU, or bin matched identifier "{raw_code}" in {bundle["warehouse"]["code"]}.',
                status_code=404,
            )

        matched_type = "HANDLING_UNIT" if hu else ("SKU" if sku else "BIN")
        resolved_sku = sku or (next((s for s in bundle["skus"] if s["id"] == hu["skuId"]), None) if hu else None)
        resolved_bin = b or (next((x for x in bundle["bins"] if x["id"] == hu["binId"]), None) if hu and hu["binId"] else None)
        return Response(
            {
                "matchedType": matched_type,
                "handlingUnit": hu,
                "sku": resolved_sku,
                "bin": resolved_bin,
            }
        )


class ReceivingRegisterView(APIView):
    permission_classes = [IsAuthenticatedOperator]

    def post(self, request: Request, warehouse_id: str) -> Response:
        session = get_active_session(request)
        assert session is not None
        bundle = load_warehouse_bundle(warehouse_id)
        if not bundle:
            raise WaretraceApiError("Warehouse not found.", status_code=404)

        body = request.data if isinstance(request.data, dict) else {}
        sku_id = body.get("skuId")
        raw_qty = body.get("quantity")
        lot_number = body.get("lotNumber")
        hu_code = body.get("huCode")

        try:
            qty = int(raw_qty)
            is_int = isinstance(raw_qty, int) or (isinstance(raw_qty, float) and raw_qty.is_integer()) or (isinstance(raw_qty, str) and raw_qty.strip().lstrip("-").isdigit())
        except Exception:
            qty = 0
            is_int = False
        if not sku_id or not is_int or qty <= 0:
            raise WaretraceApiError("Valid skuId and positive integer quantity are required.", status_code=400)

        sku = next((s for s in bundle["skus"] if s["id"] == sku_id or s["code"] == sku_id), None)
        if not sku:
            raise WaretraceApiError(f'SKU "{sku_id}" not found.', status_code=404)

        rcv_bin = next((b for b in bundle["bins"] if b["zoneType"] == "RECEIVING"), None)
        if not rcv_bin:
            raise WaretraceApiError("Warehouse has no configured receiving staging bin.", status_code=422)

        now = utc_now()
        hu_id = new_id("hu")
        wh_id = bundle["warehouse"]["id"]
        wh_code = bundle["warehouse"]["code"]
        code = str(hu_code or f"HU-{wh_code[:3]}-{random.randint(2000, 9999)}").strip().upper()
        barcode = f"QR-{code}"

        try:
            with transaction.atomic():
                HandlingUnit.objects.create(
                    id=hu_id,
                    hu_code=code,
                    barcode=barcode,
                    warehouse_id=wh_id,
                    bin_id=rcv_bin["id"],
                    sku_id=sku["id"],
                    quantity=qty,
                    status="IN_INSPECTION",
                    lot_number=str(lot_number or "LOT-26-INB"),
                    received_at=now,
                    updated_at=now,
                )
                InventoryTransaction.objects.create(
                    id=new_id("tx"),
                    warehouse_id=wh_id,
                    bin_id=rcv_bin["id"],
                    sku_id=sku["id"],
                    handling_unit_id=hu_id,
                    transaction_type="RECEIPT",
                    quantity_delta=qty,
                    previous_revision=0,
                    new_revision=1,
                    actor=session.actor,
                    reason=f"Received HU {code} at {rcv_bin['code']} pending quality inspection",
                    origin="LIVE",
                    created_at=now,
                )
        except IntegrityError as exc:
            raise WaretraceApiError(str(exc) or "Failed to register handling unit.", status_code=409)

        record_system_event(
            warehouse_id=wh_id,
            category="BIN_INSPECTION",
            severity="INFO",
            title=f"Inbound Receipt — {code} ({sku['code']} ×{qty})",
            detail=f"{session.actor} staged {code} on Receiving conveyor ({rcv_bin['code']}) pending SOP-QRN-02 inspection.",
            actor=session.actor,
            actor_role=session.role,
            entity_ref=code,
            origin="LIVE",
            sap_object="API_INBOUND_DELIVERY_SRV",
        )
        notify_warehouse_change(wh_id, "receiving.registered", ["handlingUnits", "transactions"])

        return Response(
            {
                "id": hu_id,
                "huCode": code,
                "barcode": barcode,
                "binId": rcv_bin["id"],
                "binCode": rcv_bin["code"],
                "skuId": sku["id"],
                "skuCode": sku["code"],
                "quantity": qty,
                "status": "IN_INSPECTION",
            },
            status=201,
        )


class InspectionSubmitView(APIView):
    permission_classes = [IsAuthenticatedOperator]

    def post(self, request: Request, warehouse_id: str) -> Response:
        session = get_active_session(request)
        assert session is not None
        bundle = load_warehouse_bundle(warehouse_id)
        if not bundle:
            raise WaretraceApiError("Warehouse not found.", status_code=404)

        body = request.data if isinstance(request.data, dict) else {}
        hu_id = body.get("handlingUnitId")
        verdict = body.get("verdict")
        checklist = body.get("checklist")
        notes = body.get("notes")
        evidence_ref = body.get("evidenceRef")
        putaway_bin_id = body.get("putawayBinId")

        if verdict not in {"PASS", "FAIL"}:
            raise WaretraceApiError("Inspection verdict must be PASS or FAIL.", status_code=400)

        hu = next((h for h in bundle["handlingUnits"] if h["id"] == hu_id), None)
        if not hu:
            raise WaretraceApiError(f'Handling unit "{hu_id}" not found.', status_code=404)

        qrn_bin = next((b for b in bundle["bins"] if b["isQuarantine"]), None)
        if verdict == "FAIL":
            target_bin = qrn_bin
        else:
            target_bin = (
                next((b for b in bundle["bins"] if b["id"] == putaway_bin_id and not b["isQuarantine"]), None)
                or next((b for b in bundle["bins"] if b["id"] == hu["binId"]), None)
                or next((b for b in bundle["bins"] if b["zoneType"] == "STORAGE"), None)
            )
        if not target_bin:
            raise WaretraceApiError("No valid destination bin found for inspection transition.", status_code=422)

        if verdict == "PASS" and hu["status"] == "QUARANTINED" and session.role == "OPERATOR":
            raise WaretraceApiError(
                "Quarantined stock requires SUPERVISOR or ADMIN release authorization.",
                status_code=403,
            )

        now = utc_now()
        insp_id = new_id("insp")
        wh_id = bundle["warehouse"]["id"]
        clean_notes = (
            str(notes or "").strip()
            or ("Passed receiving checklist." if verdict == "PASS" else "Failed quality checklist; moved to quarantine.")
        )

        with transaction.atomic():
            InspectionRecord.objects.create(
                id=insp_id,
                warehouse_id=wh_id,
                handling_unit_id=hu["id"],
                verdict=verdict,
                checklist_json=checklist
                or {
                    "packagingIntact": verdict == "PASS",
                    "labelLegible": True,
                    "sealVerified": verdict == "PASS",
                    "quantityMatchesManifest": True,
                },
                notes=clean_notes,
                evidence_ref=str(evidence_ref) if evidence_ref else None,
                inspector=session.actor,
                created_at=now,
            )

            if verdict == "FAIL":
                HandlingUnit.objects.filter(id=hu["id"]).update(
                    status="QUARANTINED",
                    bin_id=target_bin["id"],
                    updated_at=now,
                )
                prev_rev, new_rev = _upsert_expected_inventory(
                    warehouse_id=wh_id,
                    bin_id=target_bin["id"],
                    sku_id=hu["skuId"],
                    delta=hu["quantity"],
                    quarantine=True,
                    now=now,
                )
                InventoryTransaction.objects.create(
                    id=new_id("tx"),
                    warehouse_id=wh_id,
                    bin_id=target_bin["id"],
                    sku_id=hu["skuId"],
                    handling_unit_id=hu["id"],
                    transaction_type="QUARANTINE_MOVE",
                    quantity_delta=hu["quantity"],
                    previous_revision=prev_rev,
                    new_revision=new_rev,
                    actor=session.actor,
                    reason=f"Quarantined HU {hu['huCode']}: {str(notes or 'Failed inspection')}",
                    origin="LIVE",
                    created_at=now,
                )
                dedupe = f"quarantine:{hu['id']}:{insp_id}"
                notif, created = Notification.objects.get_or_create(
                    dedupe_key=dedupe,
                    defaults={
                        "id": new_id("notif"),
                        "warehouse_id": wh_id,
                        "severity": "HIGH",
                        "title": f"Quarantine Hold — {hu['huCode']}",
                        "message": (
                            f"{hu['quantity']} units of {hu['skuCode']} segregated into {target_bin['code']}. "
                            "Excluded from normal available stock."
                        ),
                        "entity_type": "INSPECTION",
                        "entity_id": insp_id,
                        "acknowledged": False,
                        "created_at": now,
                    },
                )
                if created:
                    emit_warehouse_ws_event(wh_id, "notification.created", {"notificationId": notif.id})
            else:
                HandlingUnit.objects.filter(id=hu["id"]).update(
                    status="AVAILABLE",
                    bin_id=target_bin["id"],
                    updated_at=now,
                )
                if hu["status"] == "IN_INSPECTION":
                    prev_rev, new_rev = _upsert_expected_inventory(
                        warehouse_id=wh_id,
                        bin_id=target_bin["id"],
                        sku_id=hu["skuId"],
                        delta=hu["quantity"],
                        quarantine=False,
                        now=now,
                    )
                    InventoryTransaction.objects.create(
                        id=new_id("tx"),
                        warehouse_id=wh_id,
                        bin_id=target_bin["id"],
                        sku_id=hu["skuId"],
                        handling_unit_id=hu["id"],
                        transaction_type="PUTAWAY",
                        quantity_delta=hu["quantity"],
                        previous_revision=prev_rev,
                        new_revision=new_rev,
                        actor=session.actor,
                        reason=f"Inspection PASS putaway for {hu['huCode']} into {target_bin['code']}",
                        origin="LIVE",
                        created_at=now,
                    )

        record_system_event(
            warehouse_id=wh_id,
            category="BIN_INSPECTION",
            severity="CRITICAL" if verdict == "FAIL" else "INFO",
            title=f"Bin Inspection {verdict} — {target_bin['code']} ({hu['huCode']})",
            detail=f"{session.actor} recorded {verdict} QA verdict for {hu['skuCode']} ({hu['quantity']} units) routed to {target_bin['code']}.",
            actor=session.actor,
            actor_role=session.role,
            entity_ref=target_bin["code"],
            origin="LIVE",
            sap_object="QM01 / QALS" if verdict == "FAIL" else "API_WAREHOUSE_ORDER_TASK",
        )
        notify_warehouse_change(
            wh_id,
            f"inspection.{verdict.lower()}",
            ["handlingUnits", "inventory", "transactions", "inspections", "notifications"],
        )

        return Response(
            {
                "id": insp_id,
                "verdict": verdict,
                "handlingUnitId": hu["id"],
                "huCode": hu["huCode"],
                "skuCode": hu["skuCode"],
                "quantity": hu["quantity"],
                "targetBinId": target_bin["id"],
                "targetBinCode": target_bin["code"],
                "targetAisle": target_bin["aisle"],
            },
            status=201,
        )


class TransferExecuteView(APIView):
    permission_classes = [IsAuthenticatedOperator]

    def post(self, request: Request, warehouse_id: str) -> Response:
        session = get_active_session(request)
        assert session is not None
        bundle = load_warehouse_bundle(warehouse_id)
        if not bundle:
            raise WaretraceApiError("Warehouse not found.", status_code=404)

        body = request.data if isinstance(request.data, dict) else {}
        mode = body.get("mode")
        target_bin_id = body.get("targetBinId")
        target_bin = next((b for b in bundle["bins"] if b["id"] == target_bin_id), None)
        if not target_bin:
            raise WaretraceApiError("Select a valid destination bin in this warehouse.", status_code=400)

        now = utc_now()
        wh_id = bundle["warehouse"]["id"]
        wh_code = bundle["warehouse"]["code"]

        if mode == "RECEIVE_AND_PUTAWAY":
            sku = next((s for s in bundle["skus"] if s["id"] == body.get("skuId")), None)
            try:
                qty = math.floor(float(body.get("quantity")))
            except Exception:
                qty = 0
            if not sku or not math.isfinite(qty) or qty <= 0:
                raise WaretraceApiError("Valid SKU and positive quantity are required.", status_code=400)

            new_hu_id = new_id("hu")
            raw_hu_code = body.get("huCode")
            final_hu_code = (
                raw_hu_code.strip().upper()
                if isinstance(raw_hu_code, str) and raw_hu_code.strip()
                else f"HU-{wh_code[:3]}-{random.randint(4000, 9999)}"
            )
            barcode = f"QR-{final_hu_code}"
            new_status = "QUARANTINED" if target_bin["isQuarantine"] else "AVAILABLE"
            lot = str(body.get("lotNumber") or "LOT-26-PUT").strip() or "LOT-26-PUT"
            notes_str = str(body.get("notes") or "").strip()

            try:
                with transaction.atomic():
                    HandlingUnit.objects.create(
                        id=new_hu_id,
                        hu_code=final_hu_code,
                        barcode=barcode,
                        warehouse_id=wh_id,
                        bin_id=target_bin["id"],
                        sku_id=sku["id"],
                        quantity=qty,
                        status=new_status,
                        lot_number=lot,
                        received_at=now,
                        updated_at=now,
                    )
                    prev_rev, new_rev = _upsert_expected_inventory(
                        warehouse_id=wh_id,
                        bin_id=target_bin["id"],
                        sku_id=sku["id"],
                        delta=qty,
                        quarantine=bool(target_bin["isQuarantine"]),
                        now=now,
                    )
                    InventoryTransaction.objects.create(
                        id=new_id("tx"),
                        warehouse_id=wh_id,
                        bin_id=target_bin["id"],
                        sku_id=sku["id"],
                        handling_unit_id=new_hu_id,
                        transaction_type="QUARANTINE_MOVE" if target_bin["isQuarantine"] else "PUTAWAY",
                        quantity_delta=qty,
                        previous_revision=prev_rev,
                        new_revision=new_rev,
                        actor=session.actor,
                        reason=notes_str
                        or f"Conveyor → AMR-S02 putaway of {final_hu_code} into {target_bin['code']} ({target_bin['aisle']})",
                        origin="LIVE",
                        created_at=now,
                    )
            except IntegrityError as exc:
                raise WaretraceApiError(str(exc) or "Failed to persist putaway transfer.", status_code=409)

            record_system_event(
                warehouse_id=wh_id,
                category="AMR_STATUS",
                severity="INFO",
                title=f"AMR-S02 Putaway — {final_hu_code} → {target_bin['code']} ({target_bin['aisle']})",
                detail=f"{session.actor} dispatched conveyor putaway of {sku['code']} ×{qty} into {target_bin['code']} ({target_bin['zoneCode']}).",
                actor=session.actor,
                actor_role=session.role,
                entity_ref=target_bin["code"],
                origin="LIVE",
                sap_object="API_WAREHOUSE_ORDER_TASK",
            )
            notify_warehouse_change(wh_id, "transfer.receive_and_putaway", ["handlingUnits", "inventory", "transactions"])

            return Response(
                {
                    "mode": "RECEIVE_AND_PUTAWAY",
                    "handlingUnitId": new_hu_id,
                    "huCode": final_hu_code,
                    "skuId": sku["id"],
                    "skuCode": sku["code"],
                    "quantity": qty,
                    "sourceBinId": None,
                    "sourceBinCode": None,
                    "targetBinId": target_bin["id"],
                    "targetBinCode": target_bin["code"],
                    "targetAisle": target_bin["aisle"],
                    "status": new_status,
                },
                status=201,
            )

        if mode == "RELOCATE_HU":
            hu_id = body.get("handlingUnitId")
            hu = next((h for h in bundle["handlingUnits"] if h["id"] == hu_id), None)
            if not hu:
                raise WaretraceApiError(f'Handling unit "{hu_id}" not found.', status_code=404)
            if hu["binId"] == target_bin["id"]:
                raise WaretraceApiError(
                    f"Handling unit {hu['huCode']} is already in bin {target_bin['code']}.",
                    status_code=400,
                )
            if hu["status"] == "QUARANTINED" and not target_bin["isQuarantine"] and session.role == "OPERATOR":
                raise WaretraceApiError(
                    "Releasing a QUARANTINED handling unit requires SUPERVISOR or ADMIN role.",
                    status_code=403,
                )

            source_bin = next((b for b in bundle["bins"] if b["id"] == hu["binId"]), None) if hu["binId"] else None
            next_status = "QUARANTINED" if target_bin["isQuarantine"] else "AVAILABLE"
            notes_str = str(body.get("notes") or "").strip()

            try:
                with transaction.atomic():
                    HandlingUnit.objects.filter(id=hu["id"]).update(
                        bin_id=target_bin["id"],
                        status=next_status,
                        updated_at=now,
                    )

                    if source_bin and hu["status"] in {"AVAILABLE", "QUARANTINED"}:
                        src_inv = (
                            ExpectedInventory.objects.select_for_update()
                            .filter(warehouse_id=wh_id, bin_id=source_bin["id"], sku_id=hu["skuId"])
                            .first()
                        )
                        if src_inv:
                            src_prev = src_inv.revision
                            src_new = src_prev + 1
                            if hu["status"] == "QUARANTINED":
                                src_inv.quarantined_quantity = max(0, src_inv.quarantined_quantity - hu["quantity"])
                                src_inv.revision = src_new
                                src_inv.updated_at = now
                                src_inv.save(update_fields=["quarantined_quantity", "revision", "updated_at"])
                            else:
                                src_inv.expected_quantity = max(0, src_inv.expected_quantity - hu["quantity"])
                                src_inv.revision = src_new
                                src_inv.updated_at = now
                                src_inv.save(update_fields=["expected_quantity", "revision", "updated_at"])

                            InventoryTransaction.objects.create(
                                id=new_id("tx"),
                                warehouse_id=wh_id,
                                bin_id=source_bin["id"],
                                sku_id=hu["skuId"],
                                handling_unit_id=hu["id"],
                                transaction_type="TRANSFER_OUT",
                                quantity_delta=-hu["quantity"],
                                previous_revision=src_prev,
                                new_revision=src_new,
                                actor=session.actor,
                                reason=f"Relocated {hu['huCode']} out of {source_bin['code']} toward {target_bin['code']}",
                                origin="LIVE",
                                created_at=now,
                            )

                    dst_prev, dst_new = _upsert_expected_inventory(
                        warehouse_id=wh_id,
                        bin_id=target_bin["id"],
                        sku_id=hu["skuId"],
                        delta=hu["quantity"],
                        quarantine=bool(target_bin["isQuarantine"]),
                        now=now,
                    )
                    InventoryTransaction.objects.create(
                        id=new_id("tx"),
                        warehouse_id=wh_id,
                        bin_id=target_bin["id"],
                        sku_id=hu["skuId"],
                        handling_unit_id=hu["id"],
                        transaction_type="QUARANTINE_MOVE" if target_bin["isQuarantine"] else "PUTAWAY",
                        quantity_delta=hu["quantity"],
                        previous_revision=dst_prev,
                        new_revision=dst_new,
                        actor=session.actor,
                        reason=notes_str
                        or f"AMR-S02 relocated {hu['huCode']} from {source_bin['code'] if source_bin else 'Receiving'} to {target_bin['code']} ({target_bin['aisle']})",
                        origin="LIVE",
                        created_at=now,
                    )
            except IntegrityError as exc:
                raise WaretraceApiError(str(exc) or "Failed to relocate handling unit.", status_code=409)

            record_system_event(
                warehouse_id=wh_id,
                category="AMR_STATUS",
                severity="INFO",
                title=f"AMR-S02 Transfer — {hu['huCode']} ({source_bin['code'] if source_bin else 'RCV'} → {target_bin['code']})",
                detail=f"{session.actor} relocated {hu['huCode']} ({hu['skuCode']} ×{hu['quantity']}) into {target_bin['code']} ({target_bin['aisle']}).",
                actor=session.actor,
                actor_role=session.role,
                entity_ref=target_bin["code"],
                origin="LIVE",
                sap_object="API_WAREHOUSE_ORDER_TASK",
            )
            notify_warehouse_change(wh_id, "transfer.relocate_hu", ["handlingUnits", "inventory", "transactions"])

            return Response(
                {
                    "mode": "RELOCATE_HU",
                    "handlingUnitId": hu["id"],
                    "huCode": hu["huCode"],
                    "skuId": hu["skuId"],
                    "skuCode": hu["skuCode"],
                    "quantity": hu["quantity"],
                    "sourceBinId": source_bin["id"] if source_bin else None,
                    "sourceBinCode": source_bin["code"] if source_bin else None,
                    "targetBinId": target_bin["id"],
                    "targetBinCode": target_bin["code"],
                    "targetAisle": target_bin["aisle"],
                    "status": next_status,
                },
                status=200,
            )

        raise WaretraceApiError("Transfer mode must be RECEIVE_AND_PUTAWAY or RELOCATE_HU.", status_code=400)


class AnalyticsView(APIView):
    def get(self, _request: Request, warehouse_id: str) -> Response:
        from audits.models import StockObservation

        seed_if_empty()
        bundle = load_warehouse_bundle(warehouse_id)
        if not bundle:
            raise WaretraceApiError("Warehouse not found.", status_code=404)

        wh_id = bundle["warehouse"]["id"]
        obs_rows = list(StockObservation.objects.filter(warehouse_id=wh_id).values("origin", "source"))

        live_audits = [a for a in bundle["audits"] if a["mode"] == "LIVE"]
        sim_audits = [a for a in bundle["audits"] if a["mode"] == "SIMULATED"]
        live_findings = [f for f in bundle["findings"] if f["origin"] == "LIVE"]
        sim_findings = [f for f in bundle["findings"] if f["origin"] == "SIMULATED"]

        resolved_findings = [f for f in bundle["findings"] if f["resolvedAt"] is not None]
        avg_review_minutes = None
        if resolved_findings:
            total_mins = 0.0
            for f in resolved_findings:
                dt_res = parse_iso(f["resolvedAt"])
                dt_det = parse_iso(f["detectedAt"])
                if dt_res and dt_det:
                    total_mins += max(0.1, (dt_res - dt_det).total_seconds() / 60.0)
            avg_review_minutes = round(total_mins / len(resolved_findings), 1)

        total_mission_distance = round(sum(float(m["travelDistanceMeters"]) for m in bundle["missions"]), 2)

        total_q = KbQuery.objects.count()
        grounded_q = KbQuery.objects.filter(insufficient_evidence=False, citation_count__gt=0).count()
        grounded_pct = round((grounded_q / total_q) * 100.0, 1) if total_q > 0 else None

        open_states = {"OPEN", "IN_REVIEW", "ESCALATED"}
        finding_types = ["MISSING", "EXCESS", "MISPLACED_HU", "STALE_SNAPSHOT", "INCOMPLETE_COVERAGE"]

        return Response(
            {
                "warehouseCode": bundle["warehouse"]["code"],
                "operational": {
                    "auditsTotal": len(live_audits),
                    "auditsCompleted": sum(1 for a in live_audits if a["status"] != "ACTIVE"),
                    "observedPositions": sum(1 for o in obs_rows if o["origin"] == "LIVE"),
                    "discrepanciesDetected": sum(1 for f in live_findings if f["findingType"] in {"MISSING", "EXCESS"}),
                    "openFindings": sum(1 for f in live_findings if f["state"] in open_states),
                    "quarantinedUnits": sum(int(i["quarantinedQuantity"]) for i in bundle["inventory"]),
                },
                "synthetic": {
                    "auditsTotal": len(sim_audits),
                    "observedPositions": sum(1 for o in obs_rows if o["origin"] == "SIMULATED"),
                    "discrepanciesDetected": sum(1 for f in sim_findings if f["findingType"] in {"MISSING", "EXCESS"}),
                    "shortages": sum(1 for f in sim_findings if f["findingType"] == "MISSING"),
                    "excesses": sum(1 for f in sim_findings if f["findingType"] == "EXCESS"),
                    "openFindings": sum(1 for f in sim_findings if f["state"] in open_states),
                    "missionsExecuted": len(bundle["missions"]),
                    "totalTravelDistanceMeters": total_mission_distance,
                },
                "reviewMetrics": {
                    "resolvedFindingsCount": len(resolved_findings),
                    "averageTimeToResolveMinutes": avg_review_minutes,
                    "totalReviewsRecorded": sum(len(f["reviews"]) for f in bundle["findings"]),
                },
                "knowledgeMetrics": {
                    "totalQueries": total_q,
                    "groundedAnswerPct": grounded_pct,
                },
                "findingsByType": [
                    {
                        "type": ft,
                        "live": sum(1 for f in live_findings if f["findingType"] == ft),
                        "simulated": sum(1 for f in sim_findings if f["findingType"] == ft),
                    }
                    for ft in finding_types
                ],
            }
        )


class NotificationAckView(APIView):
    permission_classes = [IsAuthenticatedOperator]

    def post(self, request: Request, notification_id: str) -> Response:
        session = get_active_session(request)
        assert session is not None
        notif = Notification.objects.filter(id=notification_id).first()
        if not notif:
            raise WaretraceApiError("Notification not found.", status_code=404)
        notif.acknowledged = True
        notif.acknowledged_by = session.actor
        notif.save(update_fields=["acknowledged", "acknowledged_by"])

        emit_warehouse_ws_event(notif.warehouse_id, "notification.acknowledged", {"notificationId": notif.id})
        notify_warehouse_change(notif.warehouse_id, "notification.acknowledged", ["notifications"])
        return Response({"ok": True})


class DemoResetView(APIView):
    permission_classes = [IsAuthenticatedOperator, require_roles(["SUPERVISOR", "ADMIN"])]

    def post(self, _request: Request) -> Response:
        from django.conf import settings

        if not getattr(settings, "WARETRACE_DEMO_MODE", False):
            raise WaretraceApiError(
                "Demo fixture reset is disabled outside explicit demo mode.",
                status_code=403,
            )
        reset_demo_database()
        emit_warehouse_ws_event(None, "demo.reset", {"message": "Demo warehouse fixtures restored cleanly."})
        return Response({"ok": True, "message": "Demo warehouse fixtures reset cleanly to deterministic baseline."})
