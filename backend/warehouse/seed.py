"""
Deterministic seed fixtures & reset utility (exact parity with server/db.ts seedIfEmpty & resetDemoDatabase).
"""
from __future__ import annotations

import hashlib
from datetime import datetime, timedelta, timezone

from django.db import transaction

from audits.models import AuditFinding, AuditSession, AuditSnapshot, FindingReview, StockObservation
from knowledge.models import KbChunk, KbDocument, KbQuery
from knowledge.rag_chunker import LOCAL_EMBEDDING_DIM, LOCAL_EMBEDDING_MODEL, chunk_document_text
from optimization.models import OptimizationScenario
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

BASE_TIME = datetime(2026, 11, 27, 7, 30, 0, tzinfo=timezone.utc)

SEEDED_SOPS: list[dict[str, str]] = [
    {
        "title": "SOP-INV-04: Inventory Discrepancy & Shortage Investigation Procedure",
        "filename": "SOP-INV-04-shortage-investigation.md",
        "category": "Inventory Investigation",
        "content": """# SOP-INV-04: Inventory Discrepancy & Shortage Investigation Procedure

## 1. Purpose and Control Principle
This procedure governs the investigation of physical-to-system inventory variances detected by handheld cycle counts, CSV reconciliations, or simulated AMR observations.
An observation event is evidence only and NEVER authorizes an automatic rewrite of expected inventory records.

## 2. Immediate Shortage Verification (MISSING Findings)
When a bin exhibits a negative variance (observed quantity less than expected quantity):
1. Verify the bin location barcode and SKU identifier match the audit snapshot before initiating recount.
2. Perform a blind physical recount of the target bin and confirm handling unit (HU) labels are unobstructed.
3. Inspect adjacent bays on the same rack level and directly above/below for mis-putaway stock.
4. Check the Quarantine Cage (QRN) and Receiving Staging (RCV) for units held during quality inspection or unposted returns.

## 3. Ledger & Transaction Reconciliation
Review the last 14 days of inventory transactions for the affected Bin and SKU:
1. Check whether pick confirmations were executed without decrementing expected stock or were double-picked.
2. Verify if the audit snapshot revision is stale relative to the current expected inventory revision.
3. Cross-check shipping manifests and transfer logs for unrecorded inter-bin movements.

## 4. Supervisor Escalation and Resolution
1. Shortages of 2 or more high-value servo/electronic units or >=25% bin variance require Supervisor review.
2. Document all physical verification notes in the append-only Finding Review log.
3. Only a Supervisor or Admin may approve an inventory adjustment proposal after verifying physical and ledger evidence.""",
    },
    {
        "title": "SOP-QRN-02: Receiving Inspection & Quarantine Hold Protocol",
        "filename": "SOP-QRN-02-receiving-quarantine.md",
        "category": "Quality Inspection",
        "content": """# SOP-QRN-02: Receiving Inspection & Quarantine Hold Protocol

## 1. Receiving Identification
All inbound pallets and cartons must be scanned or manually decoded at Receiving Staging (RCV-01).
Operators must verify Handling Unit (HU) code, SKU barcode, lot number, and manifest quantity before putaway.

## 2. Quality Checklist Criteria
Inspectors must evaluate four mandatory criteria:
1. Packaging integrity (no crush damage, puncture, or moisture ingress).
2. Barcode and human-readable label legibility.
3. Tamper-evident factory seal verification.
4. Physical quantity alignment with delivery manifest.

## 3. Quarantine Segregation Rules
If ANY mandatory checklist item fails, record a FAIL verdict with defect notes and evidence reference.
Failed handling units must be transferred immediately to Quarantine Cage (QRN-01) and marked QUARANTINED.
Quarantined stock must remain segregated from normal available expected stock and cannot be allocated to picks without formal quality release.""",
    },
    {
        "title": "SOP-AMR-07: Telescopic-Mast AMR Audit Operations & Provenance",
        "filename": "SOP-AMR-07-amr-audit-operations.md",
        "category": "Robotics & AMR",
        "content": """# SOP-AMR-07: Telescopic-Mast AMR Audit Operations & Provenance

## 1. Operational Scope and Safety Boundaries
The telescopic-mast Autonomous Mobile Robot (AMR-T01) operates strictly along marked navigation aisles using deterministic grid route planning.
Simulated AMR missions are explicitly tagged SIMULATED and use observation source SIMULATED_AMR.

## 2. Telescopic Mast Observation Sequence
Upon arriving at a target bin standoff coordinate:
1. Halt mobile chassis and align optical scanner face perpendicular to the rack bay.
2. Extend telescopic mast smoothly to the calibrated shelf elevation (0.55m stowed up to 4.20m Level 3).
3. Capture simulated POV optical label and unit count observation.
4. Retract mast fully to stowed height before returning to charging dock.

## 3. Observation Provenance & Human Gate
Every AMR observation must carry unique event_id, device_id, timestamp, persisted bin UUID, persisted SKU UUID, and operator actor.
Operators must explicitly review and submit simulated observations to the Audit API; background auto-submission is strictly prohibited.""",
    },
    {
        "title": "SOP-STG-05: Rack Capacity, Repackaging & Slotting Policy",
        "filename": "SOP-STG-05-storage-repackaging.md",
        "category": "Storage & Optimization",
        "content": """# SOP-STG-05: Rack Capacity, Repackaging & Slotting Policy

## 1. Bin Capacity Thresholds
Storage bins exceeding 80% unit capacity create pick congestion and heighten mis-count risk during audits.
Relocation proposals generated by Optimization Laboratory remain advisory until explicitly approved by a Supervisor.

## 2. Fragile Repackaging Constraints
Items flagged as fragile must maintain upright orientation (no 90-degree vertical tilt), include minimum 1.5 cm protective clearance, and never exceed two stacked layers per carton.
Gross carton weight including cardboard tare must never exceed ergonomic handling limits (25 kg standard, 45 kg half-pallet mechanical lift).""",
    },
]


def _days_ago(d: int) -> datetime:
    return BASE_TIME - timedelta(days=d)


def _mins_ago(m: int) -> datetime:
    return BASE_TIME - timedelta(minutes=m)


def seed_if_empty() -> None:
    if Warehouse.objects.exists():
        return

    with transaction.atomic():
        if Warehouse.objects.exists():
            return

        # 1. Warehouses
        wh_rix = Warehouse.objects.create(
            id="wh-rix-demo-0001",
            code="RIX-DEMO",
            name="Riga Industrial Fulfillment Hub",
            facility_location="Riga, Latvia · Terminal 4",
            width_meters=36,
            depth_meters=24,
            dock_x=-14.5,
            dock_z=9.0,
            created_at=BASE_TIME,
        )
        wh_hel = Warehouse.objects.create(
            id="wh-hel-hub-0002",
            code="HEL-HUB",
            name="Helsinki Nordic Parts Depot",
            facility_location="Vantaa, Finland · Logistics Park B",
            width_meters=28,
            depth_meters=20,
            dock_x=-11.0,
            dock_z=7.5,
            created_at=BASE_TIME,
        )

        # 2. Zones
        zones_data = [
            ("zone-rix-stg-a", wh_rix, "Z-STG-A", "High-Density Storage A (Aisle 1)", "STORAGE", -13.5, -5.0, -9.5, 2.5),
            ("zone-rix-stg-b", wh_rix, "Z-STG-B", "Bulk Component Storage B (Aisle 2)", "STORAGE", -3.5, 5.0, -9.5, 2.5),
            ("zone-rix-stg-c", wh_rix, "Z-STG-C", "Precision Robotics & Spares C (Aisle 3)", "STORAGE", 6.5, 15.0, -9.5, 2.5),
            ("zone-rix-rcv", wh_rix, "Z-RCV", "Inbound Receiving Dock", "RECEIVING", -16.5, -6.5, 5.5, 10.5),
            ("zone-rix-dsp", wh_rix, "Z-DSP", "Outbound Dispatch Staging", "DISPATCH", -4.5, 5.5, 5.5, 10.5),
            ("zone-rix-qrn", wh_rix, "Z-QRN", "Quality Quarantine Cage", "QUARANTINE", 7.5, 16.5, 5.5, 10.5),
            ("zone-hel-stg-a", wh_hel, "Z-STG-A", "Nordic Fast-Pick A (Aisle 1)", "STORAGE", -9.0, 0.0, -7.5, 2.5),
            ("zone-hel-stg-b", wh_hel, "Z-STG-B", "Nordic Reserve B (Aisle 2)", "STORAGE", 1.5, 10.5, -7.5, 2.5),
            ("zone-hel-rcv", wh_hel, "Z-RCV", "Receiving Bay", "RECEIVING", -12.5, -5.0, 4.5, 8.5),
            ("zone-hel-qrn", wh_hel, "Z-QRN", "Quarantine Bay", "QUARANTINE", 5.0, 12.5, 4.5, 8.5),
        ]
        Zone.objects.bulk_create(
            [
                Zone(
                    id=zid,
                    warehouse=wh,
                    code=code,
                    name=name,
                    zone_type=zt,
                    min_x=minx,
                    max_x=maxx,
                    min_z=minz,
                    max_z=maxz,
                )
                for zid, wh, code, name, zt, minx, maxx, minz, maxz in zones_data
            ]
        )

        # 3. Racks
        racks_data = [
            ("rack-rix-a", wh_rix, "zone-rix-stg-a", "R-A", "Aisle 1", -12.0, -3.5, 1.6, 9.6, 3, "EAST"),
            ("rack-rix-b", wh_rix, "zone-rix-stg-a", "R-B", "Aisle 1", -6.5, -3.5, 1.6, 9.6, 3, "WEST"),
            ("rack-rix-c", wh_rix, "zone-rix-stg-b", "R-C", "Aisle 2", -2.0, -3.5, 1.6, 9.6, 3, "EAST"),
            ("rack-rix-d", wh_rix, "zone-rix-stg-b", "R-D", "Aisle 2", 3.5, -3.5, 1.6, 9.6, 3, "WEST"),
            ("rack-rix-e", wh_rix, "zone-rix-stg-c", "R-E", "Aisle 3", 8.0, -3.5, 1.6, 9.6, 3, "EAST"),
            ("rack-rix-f", wh_rix, "zone-rix-stg-c", "R-F", "Aisle 3", 13.5, -3.5, 1.6, 9.6, 3, "WEST"),
            ("rack-rix-rcv", wh_rix, "zone-rix-rcv", "R-RCV", "Receiving Lane", -9.5, 8.2, 2.4, 1.6, 1, "NORTH"),
            ("rack-rix-dsp", wh_rix, "zone-rix-dsp", "R-DSP", "Dispatch Lane", 0.5, 8.2, 4.4, 1.6, 1, "NORTH"),
            ("rack-rix-qrn", wh_rix, "zone-rix-qrn", "R-QRN", "Quarantine Lane", 12.0, 8.2, 2.4, 1.6, 1, "NORTH"),
            ("rack-hel-a", wh_hel, "zone-hel-stg-a", "H-A", "Aisle 1", -7.2, -2.5, 1.6, 7.2, 2, "EAST"),
            ("rack-hel-b", wh_hel, "zone-hel-stg-a", "H-B", "Aisle 1", -1.8, -2.5, 1.6, 7.2, 2, "WEST"),
            ("rack-hel-c", wh_hel, "zone-hel-stg-b", "H-C", "Aisle 2", 3.2, -2.5, 1.6, 7.2, 2, "EAST"),
            ("rack-hel-d", wh_hel, "zone-hel-stg-b", "H-D", "Aisle 2", 8.6, -2.5, 1.6, 7.2, 2, "WEST"),
            ("rack-hel-rcv", wh_hel, "zone-hel-rcv", "H-RCV", "Receiving", -8.0, 6.5, 2.0, 1.4, 1, "NORTH"),
            ("rack-hel-qrn", wh_hel, "zone-hel-qrn", "H-QRN", "Quarantine", 8.5, 6.5, 2.0, 1.4, 1, "NORTH"),
        ]
        Rack.objects.bulk_create(
            [
                Rack(
                    id=rid,
                    warehouse=wh,
                    zone_id=zid,
                    code=code,
                    aisle=aisle,
                    pos_x=px,
                    pos_z=pz,
                    width=w,
                    depth=d,
                    levels=lv,
                    facing=fc,
                )
                for rid, wh, zid, code, aisle, px, pz, w, d, lv, fc in racks_data
            ]
        )

        # 4. Bins
        rix_bins = [
            ("bin-rix-a01-0001", "zone-rix-stg-a", "rack-rix-a", "A-01", "Aisle 1", 2, 1, -12.0, 2.05, -6.2, -9.25, -6.2, 12, 400, False),
            ("bin-rix-a02-0002", "zone-rix-stg-a", "rack-rix-a", "A-02", "Aisle 1", 1, 1, -12.0, 0.75, -6.2, -9.25, -6.2, 20, 600, False),
            ("bin-rix-a03-0003", "zone-rix-stg-a", "rack-rix-a", "A-03", "Aisle 1", 2, 2, -12.0, 2.05, -3.5, -9.25, -3.5, 16, 400, False),
            ("bin-rix-a04-0004", "zone-rix-stg-a", "rack-rix-a", "A-04", "Aisle 1", 3, 2, -12.0, 3.35, -3.5, -9.25, -3.5, 12, 300, False),
            ("bin-rix-a05-0005", "zone-rix-stg-a", "rack-rix-a", "A-05", "Aisle 1", 1, 3, -12.0, 0.75, -0.8, -9.25, -0.8, 24, 600, False),
            ("bin-rix-b01-0006", "zone-rix-stg-a", "rack-rix-b", "B-01", "Aisle 1", 1, 1, -6.5, 0.75, -6.2, -9.25, -6.2, 20, 500, False),
            ("bin-rix-b02-0007", "zone-rix-stg-a", "rack-rix-b", "B-02", "Aisle 1", 2, 2, -6.5, 2.05, -3.5, -9.25, -3.5, 15, 400, False),
            ("bin-rix-b03-0008", "zone-rix-stg-a", "rack-rix-b", "B-03", "Aisle 1", 3, 3, -6.5, 3.35, -0.8, -9.25, -0.8, 14, 300, False),
            ("bin-rix-c01-0009", "zone-rix-stg-b", "rack-rix-c", "C-01", "Aisle 2", 1, 1, -2.0, 0.75, -6.2, 0.75, -6.2, 30, 750, False),
            ("bin-rix-c02-0010", "zone-rix-stg-b", "rack-rix-c", "C-02", "Aisle 2", 2, 2, -2.0, 2.05, -3.5, 0.75, -3.5, 18, 450, False),
            ("bin-rix-c03-0011", "zone-rix-stg-b", "rack-rix-c", "C-03", "Aisle 2", 3, 3, -2.0, 3.35, -0.8, 0.75, -0.8, 12, 320, False),
            ("bin-rix-d01-0012", "zone-rix-stg-b", "rack-rix-d", "D-01", "Aisle 2", 1, 1, 3.5, 0.75, -6.2, 0.75, -6.2, 25, 700, False),
            ("bin-rix-d02-0013", "zone-rix-stg-b", "rack-rix-d", "D-02", "Aisle 2", 2, 2, 3.5, 2.05, -3.5, 0.75, -3.5, 20, 500, False),
            ("bin-rix-d03-0014", "zone-rix-stg-b", "rack-rix-d", "D-03", "Aisle 2", 1, 3, 3.5, 0.75, -0.8, 0.75, -0.8, 24, 650, False),
            ("bin-rix-e01-0017", "zone-rix-stg-c", "rack-rix-e", "E-01", "Aisle 3", 1, 1, 8.0, 0.75, -6.2, 10.75, -6.2, 22, 550, False),
            ("bin-rix-e02-0018", "zone-rix-stg-c", "rack-rix-e", "E-02", "Aisle 3", 2, 2, 8.0, 2.05, -3.5, 10.75, -3.5, 16, 420, False),
            ("bin-rix-e03-0019", "zone-rix-stg-c", "rack-rix-e", "E-03", "Aisle 3", 3, 3, 8.0, 3.35, -0.8, 10.75, -0.8, 14, 340, False),
            ("bin-rix-f01-0020", "zone-rix-stg-c", "rack-rix-f", "F-01", "Aisle 3", 1, 1, 13.5, 0.75, -6.2, 10.75, -6.2, 20, 500, False),
            ("bin-rix-f02-0021", "zone-rix-stg-c", "rack-rix-f", "F-02", "Aisle 3", 2, 2, 13.5, 2.05, -3.5, 10.75, -3.5, 16, 400, False),
            ("bin-rix-f03-0022", "zone-rix-stg-c", "rack-rix-f", "F-03", "Aisle 3", 3, 3, 13.5, 3.35, -0.8, 10.75, -0.8, 12, 300, False),
            ("bin-rix-rcv-0015", "zone-rix-rcv", "rack-rix-rcv", "RCV-01", "Receiving Lane", 1, 1, -9.5, 0.65, 8.2, -9.5, 5.2, 40, 1200, False),
            ("bin-rix-dsp-0023", "zone-rix-dsp", "rack-rix-dsp", "DSP-01", "Dispatch Lane", 1, 1, -0.6, 0.65, 8.2, -0.6, 5.2, 32, 950, False),
            ("bin-rix-dsp-0024", "zone-rix-dsp", "rack-rix-dsp", "DSP-02", "Dispatch Lane", 1, 2, 1.6, 0.65, 8.2, 1.6, 5.2, 32, 950, False),
            ("bin-rix-qrn-0016", "zone-rix-qrn", "rack-rix-qrn", "QRN-01", "Quarantine Lane", 1, 1, 12.0, 0.65, 8.2, 12.0, 5.2, 20, 800, True),
        ]
        hel_bins = [
            ("bin-hel-a01-0101", "zone-hel-stg-a", "rack-hel-a", "H-01", "Aisle 1", 1, 1, -7.2, 0.75, -4.2, -4.5, -4.2, 20, 500, False),
            ("bin-hel-a02-0102", "zone-hel-stg-a", "rack-hel-a", "H-02", "Aisle 1", 2, 2, -7.2, 2.05, -0.8, -4.5, -0.8, 16, 400, False),
            ("bin-hel-b01-0103", "zone-hel-stg-a", "rack-hel-b", "H-03", "Aisle 1", 1, 1, -1.8, 0.75, -4.2, -4.5, -4.2, 18, 500, False),
            ("bin-hel-b02-0106", "zone-hel-stg-a", "rack-hel-b", "H-04", "Aisle 1", 2, 2, -1.8, 2.05, -0.8, -4.5, -0.8, 16, 420, False),
            ("bin-hel-c01-0107", "zone-hel-stg-b", "rack-hel-c", "H-05", "Aisle 2", 1, 1, 3.2, 0.75, -4.2, 5.9, -4.2, 22, 600, False),
            ("bin-hel-c02-0108", "zone-hel-stg-b", "rack-hel-c", "H-06", "Aisle 2", 2, 2, 3.2, 2.05, -0.8, 5.9, -0.8, 18, 460, False),
            ("bin-hel-d01-0109", "zone-hel-stg-b", "rack-hel-d", "H-07", "Aisle 2", 1, 1, 8.6, 0.75, -2.5, 5.9, -2.5, 20, 540, False),
            ("bin-hel-rcv-0104", "zone-hel-rcv", "rack-hel-rcv", "H-RCV-01", "Receiving", 1, 1, -8.0, 0.65, 6.5, -8.0, 3.8, 30, 1000, False),
            ("bin-hel-qrn-0105", "zone-hel-qrn", "rack-hel-qrn", "H-QRN-01", "Quarantine", 1, 1, 8.5, 0.65, 6.5, 8.5, 3.8, 15, 600, True),
        ]
        Bin.objects.bulk_create(
            [
                Bin(
                    id=bid,
                    warehouse=wh,
                    zone_id=zid,
                    rack_id=rid,
                    code=code,
                    aisle=aisle,
                    level=lv,
                    bay=bay,
                    pos_x=px,
                    pos_y=py,
                    pos_z=pz,
                    width=1.5,
                    height=1.05,
                    depth=2.2,
                    standoff_x=sx,
                    standoff_z=sz,
                    capacity_units=cap,
                    max_weight_kg=wt,
                    is_quarantine=qrn,
                )
                for wh, rows in ((wh_rix, rix_bins), (wh_hel, hel_bins))
                for bid, zid, rid, code, aisle, lv, bay, px, py, pz, sx, sz, cap, wt, qrn in rows
            ]
        )

        # 5. SKUs
        skus_data = [
            ("sku-001-0001", "SKU-001", "Industrial Servo Drive 48V", "Motion Control", "4750100001011", 24, 16, 12, 2.6, True, 640),
            ("sku-002-0002", "SKU-002", "Optical Safety Light Curtain", "Safety Sensors", "4750100002025", 42, 12, 10, 1.8, True, 490),
            ("sku-003-0003", "SKU-003", "Planetary Gearbox Ratio 10:1", "Drivetrain", "4750100003039", 18, 18, 16, 4.9, False, 380),
            ("sku-004-0004", "SKU-004", "PLC Ethernet I/O Module", "Automation", "4750100004043", 15, 11, 8, 0.65, True, 295),
            ("sku-005-0005", "SKU-005", "Heavy-Duty Linear Rail 800mm", "Mechanical", "4750100005057", 82, 9, 7, 3.4, False, 210),
            ("sku-006-0006", "SKU-006", "24V Switching Power Supply 480W", "Power", "4750100006061", 20, 14, 12, 1.45, False, 165),
            ("sku-007-0007", "SKU-007", "Pneumatic Proportional Valve", "Fluid Power", "4750100007075", 16, 12, 11, 1.1, False, None),
            ("sku-008-0008", "SKU-008", "LiFePO4 Telemetry Battery Pack", "Energy", "4750100008089", 26, 18, 15, 4.2, True, 520),
            ("sku-009-0009", "SKU-009", "Ultrasonic Level Transmitter", "Instrumentation", "4750100009093", 21, 14, 14, 1.25, True, 415),
            ("sku-010-0010", "SKU-010", "6-Axis Cobot Wrist Joint Assembly", "Robotics", "4750100010105", 32, 22, 18, 6.4, True, 1280),
            ("sku-011-0011", "SKU-011", "Brushless DC Torque Motor 24V", "Motion Control", "4750100011119", 22, 16, 16, 3.8, False, 340),
            ("sku-012-0012", "SKU-012", "EtherCAT Industrial Bus Coupler", "Automation", "4750100012123", 14, 10, 9, 0.48, True, 245),
        ]
        Sku.objects.bulk_create(
            [
                Sku(
                    id=sid,
                    code=code,
                    name=name,
                    category=cat,
                    barcode=bc,
                    length_cm=lc,
                    width_cm=wc,
                    height_cm=hc,
                    weight_kg=wt,
                    fragile=frg,
                    unit_value_usd=val,
                )
                for sid, code, name, cat, bc, lc, wc, hc, wt, frg, val in skus_data
            ]
        )

        # 6. Expected Inventory
        inv_rows = [
            ("inv-rix-001", wh_rix, "bin-rix-a01-0001", "sku-001-0001", 8, 0, 3, _days_ago(19), _days_ago(2)),
            ("inv-rix-002", wh_rix, "bin-rix-a02-0002", "sku-002-0002", 14, 0, 2, _days_ago(6), _days_ago(1)),
            ("inv-rix-003", wh_rix, "bin-rix-a03-0003", "sku-003-0003", 13, 0, 4, _days_ago(24), _days_ago(3)),
            ("inv-rix-004", wh_rix, "bin-rix-a04-0004", "sku-004-0004", 10, 0, 1, None, _days_ago(5)),
            ("inv-rix-005", wh_rix, "bin-rix-a05-0005", "sku-006-0006", 18, 0, 2, _days_ago(11), _days_ago(4)),
            ("inv-rix-006", wh_rix, "bin-rix-b01-0006", "sku-001-0001", 6, 0, 2, _days_ago(8), _days_ago(2)),
            ("inv-rix-007", wh_rix, "bin-rix-b02-0007", "sku-005-0005", 12, 0, 3, _days_ago(16), _days_ago(3)),
            ("inv-rix-008", wh_rix, "bin-rix-b03-0008", "sku-007-0007", 11, 0, 1, _days_ago(29), _days_ago(7)),
            ("inv-rix-009", wh_rix, "bin-rix-c01-0009", "sku-006-0006", 26, 0, 5, _days_ago(4), _days_ago(1)),
            ("inv-rix-010", wh_rix, "bin-rix-c02-0010", "sku-008-0008", 9, 0, 2, _days_ago(15), _days_ago(2)),
            ("inv-rix-011", wh_rix, "bin-rix-c03-0011", "sku-004-0004", 4, 0, 1, _days_ago(9), _days_ago(4)),
            ("inv-rix-012", wh_rix, "bin-rix-d01-0012", "sku-003-0003", 10, 0, 2, _days_ago(5), _days_ago(2)),
            ("inv-rix-013", wh_rix, "bin-rix-d02-0013", "sku-002-0002", 5, 0, 1, _days_ago(12), _days_ago(5)),
            ("inv-rix-014", wh_rix, "bin-rix-d03-0014", "sku-007-0007", 7, 0, 1, _days_ago(7), _days_ago(3)),
            ("inv-rix-016", wh_rix, "bin-rix-e01-0017", "sku-009-0009", 16, 0, 2, _days_ago(10), _days_ago(2)),
            ("inv-rix-017", wh_rix, "bin-rix-e02-0018", "sku-010-0010", 6, 0, 3, _days_ago(18), _days_ago(1)),
            ("inv-rix-018", wh_rix, "bin-rix-e03-0019", "sku-012-0012", 11, 0, 1, None, _days_ago(6)),
            ("inv-rix-019", wh_rix, "bin-rix-f01-0020", "sku-011-0011", 15, 0, 2, _days_ago(3), _days_ago(1)),
            ("inv-rix-020", wh_rix, "bin-rix-f02-0021", "sku-010-0010", 4, 0, 2, _days_ago(14), _days_ago(3)),
            ("inv-rix-021", wh_rix, "bin-rix-f03-0022", "sku-009-0009", 9, 0, 1, _days_ago(22), _days_ago(5)),
            ("inv-rix-022", wh_rix, "bin-rix-dsp-0023", "sku-011-0011", 8, 0, 1, _days_ago(1), _days_ago(0)),
            ("inv-rix-023", wh_rix, "bin-rix-dsp-0024", "sku-012-0012", 14, 0, 1, _days_ago(1), _days_ago(0)),
            ("inv-rix-015", wh_rix, "bin-rix-qrn-0016", "sku-008-0008", 0, 3, 2, _days_ago(1), _days_ago(1)),
            ("inv-hel-001", wh_hel, "bin-hel-a01-0101", "sku-001-0001", 12, 0, 2, _days_ago(10), _days_ago(2)),
            ("inv-hel-002", wh_hel, "bin-hel-a02-0102", "sku-004-0004", 15, 0, 1, _days_ago(21), _days_ago(4)),
            ("inv-hel-003", wh_hel, "bin-hel-b01-0103", "sku-006-0006", 9, 0, 2, _days_ago(5), _days_ago(1)),
            ("inv-hel-004", wh_hel, "bin-hel-b02-0106", "sku-009-0009", 11, 0, 1, _days_ago(9), _days_ago(2)),
            ("inv-hel-005", wh_hel, "bin-hel-c01-0107", "sku-010-0010", 5, 0, 2, _days_ago(12), _days_ago(3)),
            ("inv-hel-006", wh_hel, "bin-hel-c02-0108", "sku-011-0011", 14, 0, 1, _days_ago(6), _days_ago(1)),
            ("inv-hel-007", wh_hel, "bin-hel-d01-0109", "sku-012-0012", 18, 0, 2, _days_ago(4), _days_ago(1)),
        ]
        ExpectedInventory.objects.bulk_create(
            [
                ExpectedInventory(
                    id=iid,
                    warehouse=wh,
                    bin_id=bid,
                    sku_id=sid,
                    expected_quantity=eq,
                    quarantined_quantity=qq,
                    revision=rev,
                    last_counted_at=lca,
                    updated_at=ua,
                )
                for iid, wh, bid, sid, eq, qq, rev, lca, ua in inv_rows
            ]
        )

        # 7. Handling Units
        hus_data = [
            ("hu-rix-1001", "HU-RIX-1001", "QR-HU-RIX-1001", wh_rix, "bin-rix-a01-0001", "sku-001-0001", 8, "AVAILABLE", "LOT-26-48V-A", _days_ago(14), _days_ago(2)),
            ("hu-rix-1002", "HU-RIX-1002", "QR-HU-RIX-1002", wh_rix, "bin-rix-a02-0002", "sku-002-0002", 14, "AVAILABLE", "LOT-26-OPT-B", _days_ago(12), _days_ago(1)),
            ("hu-rix-1003", "HU-RIX-1003", "QR-HU-RIX-1003", wh_rix, "bin-rix-a03-0003", "sku-003-0003", 13, "AVAILABLE", "LOT-26-GBX-C", _days_ago(10), _days_ago(3)),
            ("hu-rix-1004", "HU-RIX-1004", "QR-HU-RIX-1004", wh_rix, "bin-rix-rcv-0015", "sku-004-0004", 12, "IN_INSPECTION", "LOT-26-PLC-D", _days_ago(1), BASE_TIME),
            ("hu-rix-1005", "HU-RIX-1005", "QR-HU-RIX-1005", wh_rix, "bin-rix-rcv-0015", "sku-001-0001", 6, "IN_INSPECTION", "LOT-26-48V-E", _days_ago(0), BASE_TIME),
            ("hu-rix-1006", "HU-RIX-1006", "QR-HU-RIX-1006", wh_rix, "bin-rix-c01-0009", "sku-006-0006", 26, "AVAILABLE", "LOT-26-PSU-F", _days_ago(9), _days_ago(1)),
            ("hu-rix-1007", "HU-RIX-1007", "QR-HU-RIX-1007", wh_rix, "bin-rix-qrn-0016", "sku-008-0008", 3, "QUARANTINED", "LOT-26-BAT-Q", _days_ago(2), _days_ago(1)),
            ("hu-rix-1008", "HU-RIX-1008", "QR-HU-RIX-1008", wh_rix, "bin-rix-e02-0018", "sku-010-0010", 6, "AVAILABLE", "LOT-26-CBT-G", _days_ago(7), _days_ago(1)),
            ("hu-rix-1009", "HU-RIX-1009", "QR-HU-RIX-1009", wh_rix, "bin-rix-f01-0020", "sku-011-0011", 15, "AVAILABLE", "LOT-26-BLD-H", _days_ago(5), _days_ago(1)),
            ("hu-rix-1010", "HU-RIX-1010", "QR-HU-RIX-1010", wh_rix, "bin-rix-dsp-0023", "sku-011-0011", 8, "AVAILABLE", "LOT-26-DSP-J", _days_ago(1), BASE_TIME),
            ("hu-rix-1011", "HU-RIX-1011", "QR-HU-RIX-1011", wh_rix, "bin-rix-rcv-0015", "sku-010-0010", 4, "IN_INSPECTION", "LOT-26-CBT-K", _days_ago(0), BASE_TIME),
            ("hu-hel-2001", "HU-HEL-2001", "QR-HU-HEL-2001", wh_hel, "bin-hel-a01-0101", "sku-001-0001", 12, "AVAILABLE", "LOT-26-HEL-1", _days_ago(8), _days_ago(2)),
            ("hu-hel-2002", "HU-HEL-2002", "QR-HU-HEL-2002", wh_hel, "bin-hel-c01-0107", "sku-010-0010", 5, "AVAILABLE", "LOT-26-HEL-2", _days_ago(4), _days_ago(1)),
        ]
        HandlingUnit.objects.bulk_create(
            [
                HandlingUnit(
                    id=hid,
                    hu_code=hcode,
                    barcode=bc,
                    warehouse=wh,
                    bin_id=bid,
                    sku_id=sid,
                    quantity=qty,
                    status=st,
                    lot_number=lot,
                    received_at=ra,
                    updated_at=ua,
                )
                for hid, hcode, bc, wh, bid, sid, qty, st, lot, ra, ua in hus_data
            ]
        )

        # 8. Inventory Transactions
        txs_data = [
            ("tx-rix-001", wh_rix, "bin-rix-a01-0001", "sku-001-0001", "hu-rix-1001", "PUTAWAY", 10, 1, 2, "Janis Berzins", "Putaway from inbound shipment SHP-4418 (SAP EWM WT-400182)", "LIVE", _days_ago(14)),
            ("tx-rix-002", wh_rix, "bin-rix-a01-0001", "sku-001-0001", "hu-rix-1001", "PICK", -2, 2, 3, "Marcus Chen", "Order pick ORD-88214 (2x Servo Drive 48V · SAP Outbound OBD-99104)", "LIVE", _days_ago(2)),
            ("tx-rix-003", wh_rix, "bin-rix-qrn-0016", "sku-008-0008", "hu-rix-1007", "QUARANTINE_MOVE", 3, 1, 2, "Elena Rostova", "Failed seal integrity check on inbound battery pack lot (SAP QM-200041)", "LIVE", _days_ago(1)),
            ("tx-rix-004", wh_rix, "bin-rix-c01-0009", "sku-006-0006", "hu-rix-1006", "PUTAWAY", 26, 4, 5, "Janis Berzins", "Replenishment putaway into C-01", "LIVE", _days_ago(1)),
            ("tx-rix-005", wh_rix, "bin-rix-rcv-0015", "sku-004-0004", "hu-rix-1004", "RECEIPT", 12, 0, 1, "Marcus Chen", "Inbound dock scan manifest MNF-9021 (ASN-88412)", "LIVE", _days_ago(1)),
            ("tx-rix-006", wh_rix, "bin-rix-e02-0018", "sku-010-0010", "hu-rix-1008", "PUTAWAY", 6, 2, 3, "Janis Berzins", "High-value cobot joint stowage in Aisle 3 secure bay E-02", "LIVE", _days_ago(1)),
            ("tx-rix-007", wh_rix, "bin-rix-dsp-0023", "sku-011-0011", "hu-rix-1010", "TRANSFER", 8, 0, 1, "Marcus Chen", "Staged outbound wave W-1127 for Nordic carrier pickup", "LIVE", BASE_TIME),
        ]
        InventoryTransaction.objects.bulk_create(
            [
                InventoryTransaction(
                    id=tid,
                    warehouse=wh,
                    bin_id=bid,
                    sku_id=sid,
                    handling_unit_id=hid,
                    transaction_type=ttype,
                    quantity_delta=qd,
                    previous_revision=prev_r,
                    new_revision=new_r,
                    actor=actor,
                    reason=reason,
                    origin=orig,
                    created_at=ca,
                )
                for tid, wh, bid, sid, hid, ttype, qd, prev_r, new_r, actor, reason, orig, ca in txs_data
            ]
        )

        # 9. Historical Inspection Records
        InspectionRecord.objects.bulk_create(
            [
                InspectionRecord(
                    id="insp-rix-001",
                    warehouse=wh_rix,
                    handling_unit_id="hu-rix-1007",
                    verdict="FAIL",
                    checklist_json={
                        "packagingIntact": False,
                        "labelLegible": True,
                        "sealVerified": False,
                        "quantityMatchesManifest": True,
                    },
                    notes="Outer carton crushed on bottom-left corner; tamper seal broken on 1 of 3 battery packs. Segregated to QRN-01.",
                    evidence_ref="EVD-QRN-2026-1126-A",
                    inspector="Elena Rostova",
                    created_at=_days_ago(1),
                ),
                InspectionRecord(
                    id="insp-rix-002",
                    warehouse=wh_rix,
                    handling_unit_id="hu-rix-1002",
                    verdict="PASS",
                    checklist_json={
                        "packagingIntact": True,
                        "labelLegible": True,
                        "sealVerified": True,
                        "quantityMatchesManifest": True,
                    },
                    notes="All 14 safety light curtains verified intact against ASN-7712.",
                    evidence_ref="EVD-RCV-2026-1124-B",
                    inspector="Marcus Chen",
                    created_at=_days_ago(3),
                ),
                InspectionRecord(
                    id="insp-rix-003",
                    warehouse=wh_rix,
                    handling_unit_id="hu-rix-1008",
                    verdict="PASS",
                    checklist_json={
                        "packagingIntact": True,
                        "labelLegible": True,
                        "sealVerified": True,
                        "quantityMatchesManifest": True,
                    },
                    notes="6-Axis Cobot wrist joints shock-sensor seals verified green; cleared for Aisle 3 E-02.",
                    evidence_ref="EVD-RCV-2026-1126-C",
                    inspector="Elena Rostova",
                    created_at=_days_ago(1),
                ),
            ]
        )

        # 10. Historical LIVE baseline audit
        live_audit = AuditSession.objects.create(
            id="aud-rix-live-0001",
            code="AUD-LIVE-2026-014",
            warehouse=wh_rix,
            mode="LIVE",
            status="CLOSED",
            scope_bin_ids_json=["bin-rix-a02-0002", "bin-rix-c01-0009", "bin-rix-f01-0020"],
            created_by="Elena Rostova",
            notes="Scheduled weekly cycle count across Aisle 1, Aisle 2, and Aisle 3 fast-movers.",
            started_at=_days_ago(4),
            completed_at=_days_ago(4),
        )
        AuditSnapshot.objects.bulk_create(
            [
                AuditSnapshot(id="snap-live-1", audit=live_audit, warehouse=wh_rix, bin_id="bin-rix-a02-0002", sku_id="sku-002-0002", expected_quantity=14, inventory_revision=2, captured_at=_days_ago(4)),
                AuditSnapshot(id="snap-live-2", audit=live_audit, warehouse=wh_rix, bin_id="bin-rix-c01-0009", sku_id="sku-006-0006", expected_quantity=26, inventory_revision=5, captured_at=_days_ago(4)),
                AuditSnapshot(id="snap-live-3", audit=live_audit, warehouse=wh_rix, bin_id="bin-rix-f01-0020", sku_id="sku-011-0011", expected_quantity=15, inventory_revision=2, captured_at=_days_ago(4)),
            ]
        )
        StockObservation.objects.bulk_create(
            [
                StockObservation(id="obs-live-1", audit=live_audit, warehouse=wh_rix, event_id="evt-hh-2026-014-1", source="HANDHELD_SCANNER", device_id="HH-RIX-02", bin_id="bin-rix-a02-0002", sku_id="sku-002-0002", observed_quantity=14, actor="Marcus Chen", handling_unit_code="HU-RIX-1002", observed_at=_days_ago(4), notes="Matched baseline", origin="LIVE"),
                StockObservation(id="obs-live-2", audit=live_audit, warehouse=wh_rix, event_id="evt-hh-2026-014-2", source="HANDHELD_SCANNER", device_id="HH-RIX-02", bin_id="bin-rix-c01-0009", sku_id="sku-006-0006", observed_quantity=26, actor="Marcus Chen", handling_unit_code="HU-RIX-1006", observed_at=_days_ago(4), notes="Matched baseline", origin="LIVE"),
                StockObservation(id="obs-live-3", audit=live_audit, warehouse=wh_rix, event_id="evt-hh-2026-014-3", source="HANDHELD_SCANNER", device_id="HH-RIX-03", bin_id="bin-rix-f01-0020", sku_id="sku-011-0011", observed_quantity=15, actor="Janis Berzins", handling_unit_code="HU-RIX-1009", observed_at=_days_ago(4), notes="Matched baseline", origin="LIVE"),
            ]
        )

        # 11. Notifications
        Notification.objects.bulk_create(
            [
                Notification(
                    id="notif-qrn-001",
                    warehouse=wh_rix,
                    dedupe_key="quarantine:hu-rix-1007",
                    severity="HIGH",
                    title="Quarantine Hold Active — HU-RIX-1007",
                    message="3 units of SKU-008 segregated in QRN-01 following failed seal inspection. Excluded from available stock.",
                    entity_type="INSPECTION",
                    entity_id="insp-rix-001",
                    acknowledged=False,
                    acknowledged_by=None,
                    created_at=_days_ago(1),
                ),
                Notification(
                    id="notif-age-002",
                    warehouse=wh_rix,
                    dedupe_key="cycle-age:bin-rix-a01-0001",
                    severity="MEDIUM",
                    title="Cycle Count Due — Bin A-01 (SKU-001)",
                    message="High-value servo drive position in Aisle 1 last verified 19 days ago. Recommended for AMR-T01 audit.",
                    entity_type="FINDING",
                    entity_id="bin-rix-a01-0001",
                    acknowledged=False,
                    acknowledged_by=None,
                    created_at=BASE_TIME,
                ),
            ]
        )

        # 11b. Seed System Events
        SystemEvent.objects.bulk_create(
            [
                SystemEvent(id="evt-seed-001", warehouse=wh_rix, category="SAP_BRIDGE", severity="INFO", title="SAP EWM Stock Baseline Synced (LAGP / LQUA)", detail="Synchronized 24 storage bin coordinates and 23 expected stock positions for RIX-DEMO without variance override.", actor="SAP OData Connector", actor_role="ADMIN", entity_ref="RIX-DEMO", origin="LIVE", sap_object="API_WAREHOUSE_STOCK_2", created_at=_mins_ago(42)),
                SystemEvent(id="evt-seed-002", warehouse=wh_rix, category="BIN_INSPECTION", severity="CRITICAL", title="Quarantine Inspection FAIL — QRN-01 (HU-RIX-1007)", detail="Broken tamper seal on SKU-008 battery pack lot; segregated 3 units to QRN-01 cage and blocked pick allocation.", actor="Elena Rostova", actor_role="SUPERVISOR", entity_ref="HU-RIX-1007", origin="LIVE", sap_object="QM01 / QALS", created_at=_mins_ago(35)),
                SystemEvent(id="evt-seed-003", warehouse=wh_rix, category="AMR_STATUS", severity="INFO", title="AMR-T01 Dock Calibration Completed (IDLE)", detail="Telescopic mast homed at 0.55m; 3-aisle A* occupancy grid verified clear across Aisles 1–3.", actor="AMR-T01", actor_role="OPERATOR", entity_ref="AMR-T01", origin="SIMULATED", sap_object="EWM MFS Telegram", created_at=_mins_ago(26)),
                SystemEvent(id="evt-seed-004", warehouse=wh_rix, category="BIN_INSPECTION", severity="INFO", title="Inbound QA PASS — E-02 (HU-RIX-1008)", detail="6x 6-Axis Cobot Wrist Joint Assemblies passed shock-sensor check and stowed into Aisle 3 bay E-02.", actor="Elena Rostova", actor_role="SUPERVISOR", entity_ref="E-02", origin="LIVE", sap_object="API_WAREHOUSE_ORDER_TASK", created_at=_mins_ago(18)),
                SystemEvent(id="evt-seed-005", warehouse=wh_rix, category="AUDIT_EVENT", severity="INFO", title="Weekly LIVE Cycle Count Closed (AUD-LIVE-2026-014)", detail="Reconciled 3/3 fast-mover positions across A-02, C-01, and F-01 with 100% count match.", actor="Elena Rostova", actor_role="SUPERVISOR", entity_ref="AUD-LIVE-2026-014", origin="LIVE", sap_object="API_PHYSICAL_INVENTORY_DOC", created_at=_mins_ago(11)),
                SystemEvent(id="evt-seed-006", warehouse=wh_rix, category="ROLE_SWITCH", severity="INFO", title="Shift Supervisor Session Authenticated", detail="Elena Rostova signed in as SUPERVISOR for Riga Terminal 4 shift handover.", actor="Elena Rostova", actor_role="SUPERVISOR", entity_ref="SUPERVISOR", origin="LIVE", sap_object="SU01 / Role Gate", created_at=_mins_ago(5)),
                SystemEvent(id="evt-seed-007", warehouse=wh_hel, category="SAP_BRIDGE", severity="INFO", title="HEL-HUB 2-Aisle Topology Verified", detail="Loaded 9 bins and 7 active stock positions for Helsinki Nordic Parts Depot.", actor="SAP OData Connector", actor_role="ADMIN", entity_ref="HEL-HUB", origin="LIVE", sap_object="API_WAREHOUSE_STOCK_2", created_at=_mins_ago(20)),
            ]
        )

        # 12. Seeded SOP Knowledge Base Documents & Chunks
        for idx, sop in enumerate(SEEDED_SOPS):
            doc_id = f"kb-doc-seed-00{idx + 1}"
            content = sop["content"]
            content_hash = hashlib.sha256(content.encode("utf-8")).hexdigest()
            chunks = chunk_document_text(content)
            doc = KbDocument.objects.create(
                id=doc_id,
                title=sop["title"],
                filename=sop["filename"],
                category=sop["category"],
                mime_type="text/markdown",
                size_bytes=len(content.encode("utf-8")),
                content_hash=content_hash,
                raw_content=content,
                status="INDEXED",
                chunk_count=len(chunks),
                embedding_model=LOCAL_EMBEDDING_MODEL,
                embedding_dim=LOCAL_EMBEDDING_DIM,
                error_message=None,
                uploaded_by="Elena Rostova",
                created_at=_days_ago(10 - idx),
                indexed_at=_days_ago(10 - idx),
            )
            KbChunk.objects.bulk_create(
                [
                    KbChunk(
                        id=f"{doc_id}-chk-{ch.chunk_index}",
                        document=doc,
                        chunk_index=ch.chunk_index,
                        section_heading=ch.section_heading,
                        line_start=ch.line_start,
                        line_end=ch.line_end,
                        content=ch.content,
                        embedding_json=ch.embedding,
                        embedding_model=LOCAL_EMBEDDING_MODEL,
                        embedding_dim=LOCAL_EMBEDDING_DIM,
                    )
                    for ch in chunks
                ]
            )


def reset_demo_database() -> None:
    with transaction.atomic():
        SystemEvent.objects.all().delete()
        FindingReview.objects.all().delete()
        AuditFinding.objects.all().delete()
        StockObservation.objects.all().delete()
        AuditSnapshot.objects.all().delete()
        RobotMission.objects.all().delete()
        AuditSession.objects.all().delete()
        InspectionRecord.objects.all().delete()
        InventoryTransaction.objects.all().delete()
        HandlingUnit.objects.all().delete()
        ExpectedInventory.objects.all().delete()
        Notification.objects.all().delete()
        OptimizationScenario.objects.all().delete()
        KbChunk.objects.all().delete()
        KbDocument.objects.all().delete()
        KbQuery.objects.all().delete()
        Bin.objects.all().delete()
        Rack.objects.all().delete()
        Zone.objects.all().delete()
        Sku.objects.all().delete()
        Warehouse.objects.all().delete()
        seed_if_empty()
