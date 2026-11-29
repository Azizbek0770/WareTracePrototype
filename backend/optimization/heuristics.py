"""
Heuristic 3D repackaging, storage capacity relocation, and multi-criteria audit prioritization
(exact parity with src/domain/optimization.ts).
"""
from __future__ import annotations

import math
from datetime import datetime, timezone
from typing import Any

from core.utils import parse_iso

STANDARD_CARTONS: list[dict[str, Any]] = [
    {
        "id": "CTN-S",
        "label": "Euro Small (40 × 30 × 22 cm)",
        "lengthCm": 40,
        "widthCm": 30,
        "heightCm": 22,
        "tareWeightKg": 0.42,
        "maxLoadKg": 15,
        "cardboardAreaSqM": 0.548,
    },
    {
        "id": "CTN-M",
        "label": "Euro Medium (60 × 40 × 32 cm)",
        "lengthCm": 60,
        "widthCm": 40,
        "heightCm": 32,
        "tareWeightKg": 0.78,
        "maxLoadKg": 25,
        "cardboardAreaSqM": 1.12,
    },
    {
        "id": "CTN-L",
        "label": "Euro Large (60 × 40 × 45 cm)",
        "lengthCm": 60,
        "widthCm": 40,
        "heightCm": 45,
        "tareWeightKg": 1.05,
        "maxLoadKg": 30,
        "cardboardAreaSqM": 1.38,
    },
    {
        "id": "CTN-HD",
        "label": "Heavy-Duty Half-Pallet (80 × 60 × 40 cm)",
        "lengthCm": 80,
        "widthCm": 60,
        "heightCm": 40,
        "tareWeightKg": 1.85,
        "maxLoadKg": 45,
        "cardboardAreaSqM": 2.08,
    },
]


def _get_orientations(l: float, w: float, h: float, fragile: bool) -> list[tuple[float, float, float]]:
    if fragile:
        return [(l, w, h), (w, l, h)]
    return [
        (l, w, h),
        (l, h, w),
        (w, l, h),
        (w, h, l),
        (h, l, w),
        (h, w, l),
    ]


def evaluate_repackaging(
    *,
    item_length_cm: float,
    item_width_cm: float,
    item_height_cm: float,
    item_weight_kg: float,
    quantity: float,
    fragile: bool,
    max_carton_weight_kg: float,
    cartons: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    disclaimer = (
        "Heuristic orthogonal-grid packing evaluator across standard carton sizes. "
        "Validates exact geometric bounds, weight limits, and upright fragility constraints; "
        "does not claim global mixed-orientation optimality."
    )
    vals = [
        item_length_cm,
        item_width_cm,
        item_height_cm,
        item_weight_kg,
        quantity,
        max_carton_weight_kg,
    ]
    if any((not math.isfinite(v) or v <= 0) for v in vals):
        return {
            "algorithm": "HEURISTIC_3D_ORIENTATION_FIT",
            "algorithmDisclaimer": disclaimer,
            "valid": False,
            "validationError": "All item dimensions, weight, quantity, and carton weight limits must be strictly positive numbers.",
            "baselineSpaceUtilizationPct": 0,
            "recommendedScenario": None,
            "scenarios": [],
        }

    padding_cm = 1.5 if fragile else 0.4
    eff_l = item_length_cm + padding_cm
    eff_w = item_width_cm + padding_cm
    eff_h = item_height_cm + padding_cm
    item_vol = item_length_cm * item_width_cm * item_height_cm

    scenarios: list[dict[str, Any]] = []
    for carton in cartons or STANDARD_CARTONS:
        allowed_payload = min(carton["maxLoadKg"], max_carton_weight_kg - carton["tareWeightKg"])
        if allowed_payload < item_weight_kg:
            scenarios.append(
                {
                    "cartonId": carton["id"],
                    "cartonLabel": carton["label"],
                    "feasible": False,
                    "rejectionReason": (
                        f"Single item ({item_weight_kg:.2f} kg) exceeds allowable payload "
                        f"({max(0.0, allowed_payload):.2f} kg)."
                    ),
                    "unitsPerCarton": 0,
                    "cartonsNeeded": 0,
                    "grossWeightPerCartonKg": 0,
                    "spaceUtilizationPct": 0,
                    "materialPerUnitSqCm": 0,
                    "estimatedHandlingEffortScore": 0,
                }
            )
            continue

        best_fit = 0
        best_orient: list[float] | None = None
        for ol, ow, oh in _get_orientations(eff_l, eff_w, eff_h, fragile):
            nx = math.floor(carton["lengthCm"] / ol)
            ny = math.floor(carton["widthCm"] / ow)
            nz = math.floor(carton["heightCm"] / oh)
            max_layers = min(nz, 2) if fragile else nz
            count = nx * ny * max_layers
            if count > best_fit:
                best_fit = count
                best_orient = [round(ol, 1), round(ow, 1), round(oh, 1)]

        if best_fit == 0:
            scenarios.append(
                {
                    "cartonId": carton["id"],
                    "cartonLabel": carton["label"],
                    "feasible": False,
                    "rejectionReason": "Item geometry (including protective clearance) does not fit inside carton dimensions.",
                    "unitsPerCarton": 0,
                    "cartonsNeeded": 0,
                    "grossWeightPerCartonKg": 0,
                    "spaceUtilizationPct": 0,
                    "materialPerUnitSqCm": 0,
                    "estimatedHandlingEffortScore": 0,
                }
            )
            continue

        weight_limited_max = math.floor(allowed_payload / item_weight_kg)
        units_per_carton = max(1, min(best_fit, weight_limited_max))
        cartons_needed = math.ceil(quantity / units_per_carton)
        avg_units = quantity / cartons_needed
        gross_wt = round(carton["tareWeightKg"] + min(units_per_carton, quantity) * item_weight_kg, 2)
        carton_vol = carton["lengthCm"] * carton["widthCm"] * carton["heightCm"]
        space_util = round((avg_units * item_vol) / carton_vol * 100.0, 1)
        material_per_unit = round((cartons_needed * carton["cardboardAreaSqM"] * 10000.0) / quantity, 1)
        effort = round(cartons_needed * (1.0 + gross_wt / 25.0), 2)

        scenarios.append(
            {
                "cartonId": carton["id"],
                "cartonLabel": carton["label"],
                "feasible": True,
                "orientationCm": best_orient,
                "unitsPerCarton": units_per_carton,
                "cartonsNeeded": cartons_needed,
                "grossWeightPerCartonKg": gross_wt,
                "spaceUtilizationPct": space_util,
                "materialPerUnitSqCm": material_per_unit,
                "estimatedHandlingEffortScore": effort,
            }
        )

    feasible = [s for s in scenarios if s["feasible"]]
    feasible.sort(key=lambda s: (-s["spaceUtilizationPct"], s["estimatedHandlingEffortScore"]))
    largest_feasible = sorted(feasible, key=lambda s: s["spaceUtilizationPct"])

    return {
        "algorithm": "HEURISTIC_3D_ORIENTATION_FIT",
        "algorithmDisclaimer": disclaimer,
        "valid": True,
        "baselineSpaceUtilizationPct": largest_feasible[0]["spaceUtilizationPct"] if largest_feasible else 0,
        "recommendedScenario": feasible[0] if feasible else None,
        "scenarios": scenarios,
    }


def evaluate_storage_optimization(
    bins: list[dict[str, Any]],
    inventory: list[dict[str, Any]],
    dock_x: float,
    dock_z: float,
) -> dict[str, Any]:
    qty_by_bin: dict[str, int] = {}
    records_by_bin: dict[str, list[dict[str, Any]]] = {}
    for rec in inventory:
        b_id = rec["binId"]
        qty_by_bin[b_id] = qty_by_bin.get(b_id, 0) + int(rec["expectedQuantity"])
        records_by_bin.setdefault(b_id, []).append(rec)

    storage_bins = [b for b in bins if not b["isQuarantine"] and b["zoneType"] == "STORAGE"]
    util_sum = 0.0
    over_count = 0
    bin_metrics: list[dict[str, Any]] = []

    for b in storage_bins:
        qty = qty_by_bin.get(b["id"], 0)
        cap = int(b["capacityUnits"])
        util = (qty / cap * 100.0) if cap > 0 else 0.0
        util_sum += util
        if util >= 80.0:
            over_count += 1
        dist_from_dock = math.hypot(float(b["standoffX"]) - dock_x, float(b["standoffZ"]) - dock_z)
        bin_metrics.append({"bin": b, "qty": qty, "util": util, "dist": dist_from_dock})

    high_pressure = [m for m in bin_metrics if m["util"] >= 75.0 or (m["bin"]["level"] >= 3 and m["qty"] >= 10)]
    low_pressure = sorted([m for m in bin_metrics if m["util"] <= 45.0], key=lambda m: m["dist"])

    proposals: list[dict[str, Any]] = []
    for src in high_pressure:
        recs = records_by_bin.get(src["bin"]["id"], [])
        if not recs:
            continue
        primary = recs[0]
        half_ceil = math.ceil(primary["expectedQuantity"] / 2)
        candidate = next(
            (
                dst
                for dst in low_pressure
                if dst["bin"]["id"] != src["bin"]["id"]
                and dst["qty"] + half_ceil <= dst["bin"]["capacityUnits"]
            ),
            None,
        )
        if not candidate:
            continue
        move_units = max(1, math.floor(primary["expectedQuantity"] / 2))
        proj_src = round(((src["qty"] - move_units) / src["bin"]["capacityUnits"]) * 100.0, 1)
        proj_dst = round(((candidate["qty"] + move_units) / candidate["bin"]["capacityUnits"]) * 100.0, 1)
        travel_delta = round(candidate["dist"] - src["dist"], 2)
        proposals.append(
            {
                "sourceBinId": src["bin"]["id"],
                "sourceBinCode": src["bin"]["code"],
                "targetBinId": candidate["bin"]["id"],
                "targetBinCode": candidate["bin"]["code"],
                "skuId": primary["skuId"],
                "skuCode": primary["skuCode"],
                "currentUtilizationPct": round(src["util"], 1),
                "projectedSourceUtilizationPct": proj_src,
                "projectedTargetUtilizationPct": proj_dst,
                "travelDeltaMeters": travel_delta,
                "rationale": (
                    f"Relieves {src['util']:.0f}% capacity pressure in {src['bin']['code']} by splitting "
                    f"{move_units} units to {candidate['bin']['code']}."
                    if src["util"] >= 75.0
                    else f"Lowers high-shelf Level {src['bin']['level']} stock in {src['bin']['code']} "
                    f"to more accessible Level {candidate['bin']['level']} bin {candidate['bin']['code']}."
                ),
            }
        )

    return {
        "algorithm": "HEURISTIC_CAPACITY_ACCESSIBILITY",
        "overutilizedBinCount": over_count,
        "averageUtilizationPct": round(util_sum / len(storage_bins), 1) if storage_bins else 0.0,
        "proposals": proposals[:6],
    }


def prioritize_audit_targets(
    bins: list[dict[str, Any]],
    inventory: list[dict[str, Any]],
    skus: list[dict[str, Any]],
    findings: list[dict[str, Any]],
    dock_x: float,
    dock_z: float,
    now_dt: datetime | None = None,
) -> list[dict[str, Any]]:
    now = now_dt or datetime.now(timezone.utc)
    bin_map = {b["id"]: b for b in bins}
    sku_map = {s["id"]: s for s in skus}

    items: list[dict[str, Any]] = []
    for rec in inventory:
        b = bin_map.get(rec["binId"])
        sku = sku_map.get(rec["skuId"])
        if not b or not sku:
            continue

        matching = [f for f in findings if f["binId"] == rec["binId"] and f["skuId"] == rec["skuId"]]
        open_count = sum(1 for f in matching if f["state"] in {"OPEN", "IN_REVIEW", "ESCALATED"})
        hist_disc = sum(1 for f in matching if f["findingType"] in {"MISSING", "EXCESS"})

        last_dt = parse_iso(rec.get("lastCountedAt"))
        days_since = max(0, round((now - last_dt).total_seconds() / 86400.0)) if last_dt else None
        travel_dist = round(math.hypot(float(b["standoffX"]) - dock_x, float(b["standoffZ"]) - dock_z), 1)

        score = 0
        reasons: list[str] = []
        if open_count > 0:
            score += 40 * min(2, open_count)
            reasons.append(f"{open_count} open discrepancy finding(s)")
        if hist_disc > 0:
            score += min(25, hist_disc * 12)
            reasons.append(f"{hist_disc} historical variance event(s)")
        if days_since is None:
            score += 24
            reasons.append("Never physically counted")
        elif days_since >= 14:
            score += min(24, days_since)
            reasons.append(f"Last counted {days_since}d ago")

        valuation_basis = "Not available (no SKU valuation recorded)"
        unit_val = sku.get("unitValueUsd")
        if unit_val is not None and math.isfinite(unit_val):
            pos_val = float(unit_val) * int(rec["expectedQuantity"])
            valuation_basis = f"${pos_val:,.0f} persisted baseline value"
            if pos_val >= 5000:
                score += 15
                reasons.append(f"High persisted position value (${pos_val:,.0f})")

        accessibility_bonus = max(0, 10 - math.floor(travel_dist / 4.0))
        score += accessibility_bonus
        if not reasons:
            reasons.append(f"Routine cycle check ({travel_dist}m from AMR dock)")

        items.append(
            {
                "binId": b["id"],
                "binCode": b["code"],
                "skuId": sku["id"],
                "skuCode": sku["code"],
                "score": min(100, round(score)),
                "daysSinceLastCount": days_since,
                "openFindingCount": open_count,
                "historicalDiscrepancyCount": hist_disc,
                "travelDistanceMeters": travel_dist,
                "valuationBasis": valuation_basis,
                "reasons": reasons,
            }
        )

    items.sort(key=lambda item: item["score"], reverse=True)
    return items
