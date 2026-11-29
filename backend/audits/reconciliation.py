"""
Deterministic inventory reconciliation engine and finding state machine
(exact parity with src/domain/reconciliation.ts).
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True)
class ReconciliationSummary:
    findings: list[dict[str, Any]]
    observed_positions: int
    scoped_positions: int
    coverage_ratio: float
    shortage_count: int
    excess_count: int
    match_count: int
    stale_snapshot_count: int


def run_deterministic_reconciliation(
    *,
    audit_mode: str,
    scope_bin_ids: list[str],
    snapshots: list[dict[str, Any]],
    observations: list[dict[str, Any]],
    current_inventory: list[dict[str, Any]],
    handling_units: list[dict[str, Any]],
    recent_transactions_by_bin_sku: dict[str, list[str]],
    sku_names_by_id: dict[str, str],
) -> ReconciliationSummary:
    """
    Core invariants:
    1. An observation is NOT an inventory correction. Never mutates expected stock.
    2. Missing observations are NEVER interpreted as zero; emit INCOMPLETE_COVERAGE.
    3. Misplacement requires an explicit matching HU registered to a different bin.
    4. Numerical discrepancy = observed_quantity - expected_quantity.
    """
    findings: list[dict[str, Any]] = []

    snapshot_by_key = {f"{s['binId']}::{s['skuId']}": s for s in snapshots}
    current_inv_by_key = {f"{r['binId']}::{r['skuId']}": r for r in current_inventory}
    hu_by_code = {str(h["huCode"]).upper(): h for h in handling_units}

    latest_obs_by_key: dict[str, dict[str, Any]] = {}
    for obs in observations:
        key = f"{obs['binId']}::{obs['skuId']}"
        existing = latest_obs_by_key.get(key)
        if not existing or str(obs["observedAt"]) >= str(existing["observedAt"]):
            latest_obs_by_key[key] = obs

    shortage_count = 0
    excess_count = 0
    match_count = 0
    stale_snapshot_count = 0

    for key, obs in latest_obs_by_key.items():
        snap = snapshot_by_key.get(key)
        current_inv = current_inv_by_key.get(key)
        tx_ids = recent_transactions_by_bin_sku.get(key, [])
        sku_name = sku_names_by_id.get(obs["skuId"], obs["skuCode"])

        if snap and current_inv and current_inv["revision"] > snap["inventoryRevision"]:
            stale_snapshot_count += 1
            findings.append(
                {
                    "ruleId": "RULE-STALE-REV-001",
                    "binId": obs["binId"],
                    "binCode": obs["binCode"],
                    "skuId": obs["skuId"],
                    "skuCode": obs["skuCode"],
                    "skuName": sku_name,
                    "handlingUnitCode": obs["handlingUnitCode"],
                    "expectedQuantity": snap["expectedQuantity"],
                    "observedQuantity": obs["observedQuantity"],
                    "discrepancy": obs["observedQuantity"] - snap["expectedQuantity"],
                    "findingType": "STALE_SNAPSHOT",
                    "severity": "MEDIUM",
                    "priorityScore": 65,
                    "source": obs["source"],
                    "origin": obs["origin"],
                    "observationEventId": obs["eventId"],
                    "deviceId": obs["deviceId"],
                    "supportingTransactionIds": tx_ids,
                    "suggestedSteps": [
                        f"Inventory revision advanced from rev.{snap['inventoryRevision']} to rev.{current_inv['revision']} after audit snapshot.",
                        "Verify transactions posted after audit start before approving any discrepancy action.",
                        "Recount bin if movement occurred concurrently with observation.",
                    ],
                }
            )

        if obs["handlingUnitCode"]:
            normalized_hu = str(obs["handlingUnitCode"]).strip().upper()
            registered_hu = hu_by_code.get(normalized_hu)
            if not registered_hu:
                exp_qty = snap["expectedQuantity"] if snap else 0
                findings.append(
                    {
                        "ruleId": "RULE-HU-UNREG-002",
                        "binId": obs["binId"],
                        "binCode": obs["binCode"],
                        "skuId": obs["skuId"],
                        "skuCode": obs["skuCode"],
                        "skuName": sku_name,
                        "handlingUnitCode": obs["handlingUnitCode"],
                        "expectedQuantity": exp_qty,
                        "observedQuantity": obs["observedQuantity"],
                        "discrepancy": obs["observedQuantity"] - exp_qty,
                        "findingType": "UNREGISTERED_HU",
                        "severity": "HIGH",
                        "priorityScore": 84,
                        "source": obs["source"],
                        "origin": obs["origin"],
                        "observationEventId": obs["eventId"],
                        "deviceId": obs["deviceId"],
                        "supportingTransactionIds": tx_ids,
                        "suggestedSteps": [
                            f"Handling unit {obs['handlingUnitCode']} was observed in {obs['binCode']} but does not exist in receiving records.",
                            "Inspect physical label and cross-check receiving dock logs for unposted receipts.",
                            "Do not put away or adjust stock until receiving verifies origin.",
                        ],
                    }
                )
            elif registered_hu.get("binId") and registered_hu["binId"] != obs["binId"]:
                exp_qty = snap["expectedQuantity"] if snap else 0
                findings.append(
                    {
                        "ruleId": "RULE-HU-MISPLACED-003",
                        "binId": obs["binId"],
                        "binCode": obs["binCode"],
                        "skuId": obs["skuId"],
                        "skuCode": obs["skuCode"],
                        "skuName": sku_name,
                        "handlingUnitCode": registered_hu["huCode"],
                        "expectedQuantity": exp_qty,
                        "observedQuantity": obs["observedQuantity"],
                        "discrepancy": obs["observedQuantity"] - exp_qty,
                        "findingType": "MISPLACED_HU",
                        "severity": "HIGH",
                        "priorityScore": 86,
                        "source": obs["source"],
                        "origin": obs["origin"],
                        "observationEventId": obs["eventId"],
                        "deviceId": obs["deviceId"],
                        "supportingTransactionIds": tx_ids,
                        "suggestedSteps": [
                            f"Registered HU {registered_hu['huCode']} is assigned to bin {registered_hu.get('binCode') or registered_hu['binId']} but observed in {obs['binCode']}.",
                            "Verify whether an unrecorded transfer occurred between bins.",
                            "Confirm physical SKU match before authorizing bin relocation.",
                        ],
                    }
                )

        if not snap:
            if obs["observedQuantity"] > 0:
                excess_count += 1
                findings.append(
                    {
                        "ruleId": "RULE-BIN-ASSOC-004",
                        "binId": obs["binId"],
                        "binCode": obs["binCode"],
                        "skuId": obs["skuId"],
                        "skuCode": obs["skuCode"],
                        "skuName": sku_name,
                        "handlingUnitCode": obs["handlingUnitCode"],
                        "expectedQuantity": 0,
                        "observedQuantity": obs["observedQuantity"],
                        "discrepancy": obs["observedQuantity"],
                        "findingType": "INCORRECT_BIN_ASSOCIATION",
                        "severity": "HIGH",
                        "priorityScore": 80,
                        "source": obs["source"],
                        "origin": obs["origin"],
                        "observationEventId": obs["eventId"],
                        "deviceId": obs["deviceId"],
                        "supportingTransactionIds": tx_ids,
                        "suggestedSteps": [
                            f"Observed {obs['observedQuantity']} units of {obs['skuCode']} in {obs['binCode']}, where no baseline stock was expected.",
                            "Check neighboring bins in the same aisle for a corresponding shortage.",
                            "Verify recent putaway transactions for mis-scanned location labels.",
                        ],
                    }
                )
            continue

        discrepancy = obs["observedQuantity"] - snap["expectedQuantity"]
        if discrepancy < 0:
            shortage_count += 1
            abs_diff = abs(discrepancy)
            severity = (
                "CRITICAL"
                if (abs_diff >= 5 or (snap["expectedQuantity"] > 0 and abs_diff / snap["expectedQuantity"] >= 0.25))
                else "HIGH"
            )
            findings.append(
                {
                    "ruleId": "RULE-QTY-SHORTAGE-005",
                    "binId": obs["binId"],
                    "binCode": obs["binCode"],
                    "skuId": obs["skuId"],
                    "skuCode": obs["skuCode"],
                    "skuName": sku_name,
                    "handlingUnitCode": obs["handlingUnitCode"],
                    "expectedQuantity": snap["expectedQuantity"],
                    "observedQuantity": obs["observedQuantity"],
                    "discrepancy": discrepancy,
                    "findingType": "MISSING",
                    "severity": severity,
                    "priorityScore": min(99, 72 + abs_diff * 6),
                    "source": obs["source"],
                    "origin": obs["origin"],
                    "observationEventId": obs["eventId"],
                    "deviceId": obs["deviceId"],
                    "supportingTransactionIds": tx_ids,
                    "suggestedSteps": [
                        f"Confirm physical count of {obs['skuCode']} at {obs['binCode']} (expected {snap['expectedQuantity']}, observed {obs['observedQuantity']}, variance {discrepancy}).",
                        "Inspect adjacent bins in the same rack bay and lower/upper shelf levels for mis-putaway units.",
                        "Review recent pick and transfer transactions against shipping manifests and quarantine holds.",
                        "Escalate to supervisor for approved cycle-count resolution; do not alter expected stock automatically.",
                    ],
                }
            )
        elif discrepancy > 0:
            excess_count += 1
            findings.append(
                {
                    "ruleId": "RULE-QTY-EXCESS-006",
                    "binId": obs["binId"],
                    "binCode": obs["binCode"],
                    "skuId": obs["skuId"],
                    "skuCode": obs["skuCode"],
                    "skuName": sku_name,
                    "handlingUnitCode": obs["handlingUnitCode"],
                    "expectedQuantity": snap["expectedQuantity"],
                    "observedQuantity": obs["observedQuantity"],
                    "discrepancy": discrepancy,
                    "findingType": "EXCESS",
                    "severity": "HIGH" if discrepancy >= 5 else "MEDIUM",
                    "priorityScore": min(92, 60 + discrepancy * 4),
                    "source": obs["source"],
                    "origin": obs["origin"],
                    "observationEventId": obs["eventId"],
                    "deviceId": obs["deviceId"],
                    "supportingTransactionIds": tx_ids,
                    "suggestedSteps": [
                        f"Verify unit count and SKU barcode at {obs['binCode']} (+{discrepancy} above expected {snap['expectedQuantity']}).",
                        "Check for unposted return-to-stock or duplicate putaway from receiving.",
                        "Cross-check shortage findings for the same SKU in nearby bins.",
                    ],
                }
            )
        else:
            match_count += 1

    scope_set = set(scope_bin_ids)
    scoped_snapshots = [s for s in snapshots if not scope_set or s["binId"] in scope_set]
    for snap in scoped_snapshots:
        key = f"{snap['binId']}::{snap['skuId']}"
        if key not in latest_obs_by_key:
            sku_name = sku_names_by_id.get(snap["skuId"], snap["skuCode"])
            findings.append(
                {
                    "ruleId": "RULE-COVERAGE-007",
                    "binId": snap["binId"],
                    "binCode": snap["binCode"],
                    "skuId": snap["skuId"],
                    "skuCode": snap["skuCode"],
                    "skuName": sku_name,
                    "handlingUnitCode": None,
                    "expectedQuantity": snap["expectedQuantity"],
                    "observedQuantity": None,
                    "discrepancy": None,
                    "findingType": "INCOMPLETE_COVERAGE",
                    "severity": "LOW",
                    "priorityScore": 35,
                    "source": "SYSTEM",
                    "origin": audit_mode,
                    "observationEventId": None,
                    "deviceId": None,
                    "supportingTransactionIds": recent_transactions_by_bin_sku.get(key, []),
                    "suggestedSteps": [
                        f"No observation was recorded for {snap['skuCode']} in {snap['binCode']}.",
                        "Missing observations are NOT treated as a zero physical count.",
                        "Dispatch operator or AMR mission to complete coverage before closing audit.",
                    ],
                }
            )

    findings.sort(key=lambda item: item["priorityScore"], reverse=True)

    scoped_positions = len(scoped_snapshots)
    observed_scoped = sum(
        1 for s in scoped_snapshots if f"{s['binId']}::{s['skuId']}" in latest_obs_by_key
    )
    coverage_ratio = (observed_scoped / scoped_positions) if scoped_positions > 0 else 1.0

    return ReconciliationSummary(
        findings=findings,
        observed_positions=len(latest_obs_by_key),
        scoped_positions=scoped_positions,
        coverage_ratio=coverage_ratio,
        shortage_count=shortage_count,
        excess_count=excess_count,
        match_count=match_count,
        stale_snapshot_count=stale_snapshot_count,
    )


def is_valid_state_transition(current: str, action: str) -> dict[str, Any]:
    if current in {"RESOLVED", "DISMISSED"}:
        return {
            "valid": False,
            "nextState": current,
            "reason": f"Finding is already closed in state {current}.",
        }
    if action in {"ACKNOWLEDGE", "ASSIGN_INVESTIGATOR", "REQUEST_RECOUNT"}:
        return {"valid": True, "nextState": "IN_REVIEW"}
    if action == "ESCALATE_SUPERVISOR":
        return {"valid": True, "nextState": "ESCALATED"}
    if action in {"APPROVE_ADJUSTMENT_PROPOSAL", "MARK_RESOLVED"}:
        return {"valid": True, "nextState": "RESOLVED"}
    if action == "DISMISS_FALSE_POSITIVE":
        return {"valid": True, "nextState": "DISMISSED"}
    return {"valid": False, "nextState": current, "reason": f"Unsupported review action {action}."}
