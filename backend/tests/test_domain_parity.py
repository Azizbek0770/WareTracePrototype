from __future__ import annotations

from datetime import datetime, timezone

import pytest

from audits.reconciliation import is_valid_state_transition, run_deterministic_reconciliation
from knowledge.rag_chunker import (
    LOCAL_EMBEDDING_DIM,
    LOCAL_EMBEDDING_MODEL,
    StoredChunkRecord,
    chunk_document_text,
    compute_local_embedding,
    retrieve_relevant_chunks,
    verify_index_compatibility,
)
from optimization.heuristics import evaluate_repackaging
from robotics.pathfinding import build_occupancy_grid, find_astar_path


def test_reconciliation_detects_a01_shortage_and_incomplete_coverage() -> None:
    result = run_deterministic_reconciliation(
        audit_mode="SIMULATED",
        scope_bin_ids=["bin-a01", "bin-a02"],
        snapshots=[
            {
                "id": "snap-1",
                "auditId": "aud-1",
                "warehouseId": "wh-rix",
                "binId": "bin-a01",
                "binCode": "A-01",
                "skuId": "sku-001",
                "skuCode": "SKU-001",
                "expectedQuantity": 8,
                "inventoryRevision": 3,
                "capturedAt": "2026-11-27T08:00:00Z",
            },
            {
                "id": "snap-2",
                "auditId": "aud-1",
                "warehouseId": "wh-rix",
                "binId": "bin-a02",
                "binCode": "A-02",
                "skuId": "sku-002",
                "skuCode": "SKU-002",
                "expectedQuantity": 12,
                "inventoryRevision": 1,
                "capturedAt": "2026-11-27T08:00:00Z",
            },
        ],
        observations=[
            {
                "id": "obs-1",
                "auditId": "aud-1",
                "warehouseId": "wh-rix",
                "eventId": "evt-sim-1",
                "source": "SIMULATED_AMR",
                "deviceId": "AMR-T01",
                "binId": "bin-a01",
                "binCode": "A-01",
                "skuId": "sku-001",
                "skuCode": "SKU-001",
                "observedQuantity": 6,
                "actor": "Elena Rostova",
                "handlingUnitCode": None,
                "observedAt": "2026-11-27T08:05:00Z",
                "notes": None,
                "origin": "SIMULATED",
            }
        ],
        current_inventory=[
            {
                "id": "inv-1",
                "warehouseId": "wh-rix",
                "binId": "bin-a01",
                "binCode": "A-01",
                "skuId": "sku-001",
                "skuCode": "SKU-001",
                "skuName": "Industrial Servo Drive 48V",
                "expectedQuantity": 8,
                "quarantinedQuantity": 0,
                "revision": 3,
                "lastCountedAt": None,
                "updatedAt": "2026-11-27T08:00:00Z",
            }
        ],
        handling_units=[],
        recent_transactions_by_bin_sku={"bin-a01::sku-001": ["tx-100"]},
        sku_names_by_id={"sku-001": "Industrial Servo Drive 48V", "sku-002": "Optical Safety Relay"},
    )

    shortage = next((f for f in result.findings if f["binCode"] == "A-01" and f["findingType"] == "MISSING"), None)
    assert shortage is not None
    assert shortage["expectedQuantity"] == 8
    assert shortage["observedQuantity"] == 6
    assert shortage["discrepancy"] == -2
    assert shortage["source"] == "SIMULATED_AMR"

    coverage = next((f for f in result.findings if f["binCode"] == "A-02"), None)
    assert coverage is not None
    assert coverage["findingType"] == "INCOMPLETE_COVERAGE"
    assert coverage["observedQuantity"] is None
    assert coverage["discrepancy"] is None


def test_reconciliation_stale_snapshot_misplaced_hu_and_terminal_guard() -> None:
    result = run_deterministic_reconciliation(
        audit_mode="LIVE",
        scope_bin_ids=["bin-a01"],
        snapshots=[
            {
                "id": "snap-1",
                "auditId": "aud-2",
                "warehouseId": "wh-rix",
                "binId": "bin-a01",
                "binCode": "A-01",
                "skuId": "sku-001",
                "skuCode": "SKU-001",
                "expectedQuantity": 8,
                "inventoryRevision": 2,
                "capturedAt": "2026-11-27T08:00:00Z",
            }
        ],
        observations=[
            {
                "id": "obs-2",
                "auditId": "aud-2",
                "warehouseId": "wh-rix",
                "eventId": "evt-live-2",
                "source": "HANDHELD_SCANNER",
                "deviceId": "HH-04",
                "binId": "bin-a01",
                "binCode": "A-01",
                "skuId": "sku-001",
                "skuCode": "SKU-001",
                "observedQuantity": 8,
                "actor": "Marcus Chen",
                "handlingUnitCode": "HU-RIX-1002",
                "observedAt": "2026-11-27T08:10:00Z",
                "notes": None,
                "origin": "LIVE",
            }
        ],
        current_inventory=[
            {
                "id": "inv-1",
                "warehouseId": "wh-rix",
                "binId": "bin-a01",
                "binCode": "A-01",
                "skuId": "sku-001",
                "skuCode": "SKU-001",
                "skuName": "Industrial Servo Drive 48V",
                "expectedQuantity": 8,
                "quarantinedQuantity": 0,
                "revision": 4,
                "lastCountedAt": None,
                "updatedAt": "2026-11-27T08:09:00Z",
            }
        ],
        handling_units=[
            {
                "id": "hu-2",
                "huCode": "HU-RIX-1002",
                "binId": "bin-b01",
                "binCode": "B-01",
            }
        ],
        recent_transactions_by_bin_sku={},
        sku_names_by_id={"sku-001": "Industrial Servo Drive 48V"},
    )

    assert any(f["findingType"] == "STALE_SNAPSHOT" for f in result.findings)
    assert any(f["findingType"] == "MISPLACED_HU" for f in result.findings)
    assert is_valid_state_transition("RESOLVED", "ACKNOWLEDGE")["valid"] is False


def test_astar_pathfinding_routes_around_racks() -> None:
    racks = [{"posX": -4.0, "posZ": -1.0, "width": 2.0, "depth": 8.0}]
    grid = build_occupancy_grid(24.0, 18.0, racks, 1.0, 0.35)

    valid = find_astar_path(grid, (-9.5, 6.5), (-1.5, -2.5))
    assert valid["reachable"] is True
    assert len(valid["waypoints"]) >= 2
    assert valid["totalDistanceMeters"] > 5.0

    blocked = find_astar_path(grid, (-9.5, 6.5), (-4.0, -1.0))
    assert blocked["reachable"] is False
    assert blocked["error"]


def test_repackaging_validation_and_fit() -> None:
    invalid = evaluate_repackaging(
        item_length_cm=-10,
        item_width_cm=10,
        item_height_cm=10,
        item_weight_kg=1,
        quantity=10,
        fragile=False,
        max_carton_weight_kg=25,
    )
    assert invalid["valid"] is False

    valid = evaluate_repackaging(
        item_length_cm=18,
        item_width_cm=12,
        item_height_cm=10,
        item_weight_kg=1.4,
        quantity=24,
        fragile=True,
        max_carton_weight_kg=25,
    )
    assert valid["valid"] is True
    assert valid["recommendedScenario"]["feasible"] is True
    assert valid["algorithm"] == "HEURISTIC_3D_ORIENTATION_FIT"


def test_rag_chunker_determinism_and_compatibility() -> None:
    doc_text = (
        "# SOP-INV-04 Inventory Shortage Investigation\n"
        "1. Immediate Verification\n"
        "Verify bin barcode and SKU code physically before proposing adjustments.\n"
        "Check adjacent rack bays for mis-putaway stock.\n\n"
        "2. Supervisor Escalation\n"
        "Record all findings in the append-only review queue. Never mutate expected stock automatically."
    )
    chunks = chunk_document_text(doc_text)
    assert len(chunks) >= 2
    assert chunks[0].line_start == 1
    assert len(chunks[0].embedding) == LOCAL_EMBEDDING_DIM

    # Deterministic repeatability check
    assert compute_local_embedding("shortage investigation bin barcode") == compute_local_embedding(
        "shortage investigation bin barcode"
    )

    corpus = [
        StoredChunkRecord(
            id=f"chk-{c.chunk_index}",
            document_id="doc-1",
            document_title="SOP-INV-04",
            filename="sop-inv-04.md",
            section_heading=c.section_heading,
            line_start=c.line_start,
            line_end=c.line_end,
            content=c.content,
            embedding=c.embedding,
            embedding_model=LOCAL_EMBEDDING_MODEL,
            embedding_dim=LOCAL_EMBEDDING_DIM,
        )
        for c in chunks
    ]
    res = retrieve_relevant_chunks("shortage investigation bin barcode mis-putaway", corpus, 3)
    assert res["compatible"] is True
    assert len(res["results"]) >= 1

    ok, _ = verify_index_compatibility([{"embeddingModel": "legacy-384d", "embeddingDim": 384}])
    assert ok is False
