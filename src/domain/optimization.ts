import type { AuditFinding, Bin, ExpectedInventoryRecord, Sku } from './types.js';

export interface RepackagingInput {
  itemLengthCm: number;
  itemWidthCm: number;
  itemHeightCm: number;
  itemWeightKg: number;
  quantity: number;
  fragile: boolean;
  maxCartonWeightKg: number;
}

export interface CartonSpec {
  id: string;
  label: string;
  lengthCm: number;
  widthCm: number;
  heightCm: number;
  tareWeightKg: number;
  maxLoadKg: number;
  cardboardAreaSqM: number;
}

export interface RepackagingScenarioResult {
  cartonId: string;
  cartonLabel: string;
  feasible: boolean;
  rejectionReason?: string;
  orientationCm?: [number, number, number];
  unitsPerCarton: number;
  cartonsNeeded: number;
  grossWeightPerCartonKg: number;
  spaceUtilizationPct: number;
  materialPerUnitSqCm: number;
  estimatedHandlingEffortScore: number;
}

export interface RepackagingEvaluation {
  algorithm: 'HEURISTIC_3D_ORIENTATION_FIT';
  algorithmDisclaimer: string;
  valid: boolean;
  validationError?: string;
  baselineSpaceUtilizationPct: number;
  recommendedScenario: RepackagingScenarioResult | null;
  scenarios: RepackagingScenarioResult[];
}

export const STANDARD_CARTONS: CartonSpec[] = [
  {
    id: 'CTN-S',
    label: 'Euro Small (40 × 30 × 22 cm)',
    lengthCm: 40,
    widthCm: 30,
    heightCm: 22,
    tareWeightKg: 0.42,
    maxLoadKg: 15,
    cardboardAreaSqM: 0.548,
  },
  {
    id: 'CTN-M',
    label: 'Euro Medium (60 × 40 × 32 cm)',
    lengthCm: 60,
    widthCm: 40,
    heightCm: 32,
    tareWeightKg: 0.78,
    maxLoadKg: 25,
    cardboardAreaSqM: 1.12,
  },
  {
    id: 'CTN-L',
    label: 'Euro Large (60 × 40 × 45 cm)',
    lengthCm: 60,
    widthCm: 40,
    heightCm: 45,
    tareWeightKg: 1.05,
    maxLoadKg: 30,
    cardboardAreaSqM: 1.38,
  },
  {
    id: 'CTN-HD',
    label: 'Heavy-Duty Half-Pallet (80 × 60 × 40 cm)',
    lengthCm: 80,
    widthCm: 60,
    heightCm: 40,
    tareWeightKg: 1.85,
    maxLoadKg: 45,
    cardboardAreaSqM: 2.08,
  },
];

function getOrientations(
  l: number,
  w: number,
  h: number,
  fragile: boolean,
): Array<[number, number, number]> {
  // Fragile items must remain upright (height along Z-axis only)
  if (fragile) {
    return [
      [l, w, h],
      [w, l, h],
    ];
  }
  return [
    [l, w, h],
    [l, h, w],
    [w, l, h],
    [w, h, l],
    [h, l, w],
    [h, w, l],
  ];
}

/**
 * Constraint-validated heuristic 3D repackaging evaluator.
 * Explicitly labeled heuristic: evaluates single-orientation orthogonal grid packing per standard carton.
 */
export function evaluateRepackaging(
  input: RepackagingInput,
  cartons: CartonSpec[] = STANDARD_CARTONS,
): RepackagingEvaluation {
  const disclaimer =
    'Heuristic orthogonal-grid packing evaluator across standard carton sizes. Validates exact geometric bounds, weight limits, and upright fragility constraints; does not claim global mixed-orientation optimality.';

  if (
    !Number.isFinite(input.itemLengthCm) ||
    !Number.isFinite(input.itemWidthCm) ||
    !Number.isFinite(input.itemHeightCm) ||
    !Number.isFinite(input.itemWeightKg) ||
    !Number.isFinite(input.quantity) ||
    !Number.isFinite(input.maxCartonWeightKg) ||
    input.itemLengthCm <= 0 ||
    input.itemWidthCm <= 0 ||
    input.itemHeightCm <= 0 ||
    input.itemWeightKg <= 0 ||
    input.quantity <= 0 ||
    input.maxCartonWeightKg <= 0
  ) {
    return {
      algorithm: 'HEURISTIC_3D_ORIENTATION_FIT',
      algorithmDisclaimer: disclaimer,
      valid: false,
      validationError: 'All item dimensions, weight, quantity, and carton weight limits must be strictly positive numbers.',
      baselineSpaceUtilizationPct: 0,
      recommendedScenario: null,
      scenarios: [],
    };
  }

  const paddingCm = input.fragile ? 1.5 : 0.4;
  const effL = input.itemLengthCm + paddingCm;
  const effW = input.itemWidthCm + paddingCm;
  const effH = input.itemHeightCm + paddingCm;
  const itemVol = input.itemLengthCm * input.itemWidthCm * input.itemHeightCm;

  const scenarios: RepackagingScenarioResult[] = cartons.map((carton) => {
    const allowedPayload = Math.min(carton.maxLoadKg, input.maxCartonWeightKg - carton.tareWeightKg);
    if (allowedPayload < input.itemWeightKg) {
      return {
        cartonId: carton.id,
        cartonLabel: carton.label,
        feasible: false,
        rejectionReason: `Single item (${input.itemWeightKg.toFixed(2)} kg) exceeds allowable payload (${Math.max(0, allowedPayload).toFixed(2)} kg).`,
        unitsPerCarton: 0,
        cartonsNeeded: 0,
        grossWeightPerCartonKg: 0,
        spaceUtilizationPct: 0,
        materialPerUnitSqCm: 0,
        estimatedHandlingEffortScore: 0,
      };
    }

    const orientations = getOrientations(effL, effW, effH, input.fragile);
    let bestFit = 0;
    let bestOrient: [number, number, number] | undefined;

    for (const [ol, ow, oh] of orientations) {
      const nx = Math.floor(carton.lengthCm / ol);
      const ny = Math.floor(carton.widthCm / ow);
      const nz = Math.floor(carton.heightCm / oh);
      const maxLayers = input.fragile ? Math.min(nz, 2) : nz;
      const count = nx * ny * maxLayers;
      if (count > bestFit) {
        bestFit = count;
        bestOrient = [Number(ol.toFixed(1)), Number(ow.toFixed(1)), Number(oh.toFixed(1))];
      }
    }

    if (bestFit === 0) {
      return {
        cartonId: carton.id,
        cartonLabel: carton.label,
        feasible: false,
        rejectionReason: 'Item geometry (including protective clearance) does not fit inside carton dimensions.',
        unitsPerCarton: 0,
        cartonsNeeded: 0,
        grossWeightPerCartonKg: 0,
        spaceUtilizationPct: 0,
        materialPerUnitSqCm: 0,
        estimatedHandlingEffortScore: 0,
      };
    }

    const weightLimitedMax = Math.floor(allowedPayload / input.itemWeightKg);
    const unitsPerCarton = Math.max(1, Math.min(bestFit, weightLimitedMax));
    const cartonsNeeded = Math.ceil(input.quantity / unitsPerCarton);
    const avgUnitsInCarton = input.quantity / cartonsNeeded;
    const grossWeightPerCartonKg = Number(
      (carton.tareWeightKg + Math.min(unitsPerCarton, input.quantity) * input.itemWeightKg).toFixed(2),
    );
    const cartonVol = carton.lengthCm * carton.widthCm * carton.heightCm;
    const spaceUtilizationPct = Number(((avgUnitsInCarton * itemVol) / cartonVol * 100).toFixed(1));
    const materialPerUnitSqCm = Number(
      ((cartonsNeeded * carton.cardboardAreaSqM * 10000) / input.quantity).toFixed(1),
    );
    // Lower handling effort score is better: weighted cartons moved + ergonomic weight factor
    const estimatedHandlingEffortScore = Number(
      (cartonsNeeded * (1 + grossWeightPerCartonKg / 25)).toFixed(2),
    );

    return {
      cartonId: carton.id,
      cartonLabel: carton.label,
      feasible: true,
      orientationCm: bestOrient,
      unitsPerCarton,
      cartonsNeeded,
      grossWeightPerCartonKg,
      spaceUtilizationPct,
      materialPerUnitSqCm,
      estimatedHandlingEffortScore,
    };
  });

  const feasible = scenarios.filter((s) => s.feasible);
  feasible.sort((a, b) => {
    if (b.spaceUtilizationPct !== a.spaceUtilizationPct) {
      return b.spaceUtilizationPct - a.spaceUtilizationPct;
    }
    return a.estimatedHandlingEffortScore - b.estimatedHandlingEffortScore;
  });

  const largestFeasible = [...feasible].sort((a, b) => a.spaceUtilizationPct - b.spaceUtilizationPct)[0];
  return {
    algorithm: 'HEURISTIC_3D_ORIENTATION_FIT',
    algorithmDisclaimer: disclaimer,
    valid: true,
    baselineSpaceUtilizationPct: largestFeasible?.spaceUtilizationPct ?? 0,
    recommendedScenario: feasible[0] ?? null,
    scenarios,
  };
}

export interface StorageProposal {
  sourceBinId: string;
  sourceBinCode: string;
  targetBinId: string;
  targetBinCode: string;
  skuId: string;
  skuCode: string;
  currentUtilizationPct: number;
  projectedSourceUtilizationPct: number;
  projectedTargetUtilizationPct: number;
  travelDeltaMeters: number;
  rationale: string;
}

/**
 * Evaluates bin capacity pressure & aisle distance to propose relocation scenarios.
 * Proposals never execute stock moves automatically.
 */
export function evaluateStorageOptimization(
  bins: Bin[],
  inventory: ExpectedInventoryRecord[],
  dockX: number,
  dockZ: number,
): {
  algorithm: 'HEURISTIC_CAPACITY_ACCESSIBILITY';
  overutilizedBinCount: number;
  averageUtilizationPct: number;
  proposals: StorageProposal[];
} {
  const qtyByBin = new Map<string, number>();
  const recordsByBin = new Map<string, ExpectedInventoryRecord[]>();
  for (const rec of inventory) {
    qtyByBin.set(rec.binId, (qtyByBin.get(rec.binId) ?? 0) + rec.expectedQuantity);
    const list = recordsByBin.get(rec.binId) ?? [];
    list.push(rec);
    recordsByBin.set(rec.binId, list);
  }

  const storageBins = bins.filter((b) => !b.isQuarantine && b.zoneType === 'STORAGE');
  let utilSum = 0;
  let overCount = 0;

  const binMetrics = storageBins.map((b) => {
    const qty = qtyByBin.get(b.id) ?? 0;
    const util = b.capacityUnits > 0 ? (qty / b.capacityUnits) * 100 : 0;
    utilSum += util;
    if (util >= 80) overCount += 1;
    const distFromDock = Math.hypot(b.standoffX - dockX, b.standoffZ - dockZ);
    return { bin: b, qty, util, distFromDock };
  });

  const proposals: StorageProposal[] = [];
  const highPressure = binMetrics.filter((m) => m.util >= 75 || (m.bin.level >= 3 && m.qty >= 10));
  const lowPressure = binMetrics
    .filter((m) => m.util <= 45)
    .sort((a, b) => a.distFromDock - b.distFromDock);

  for (const src of highPressure) {
    const recs = recordsByBin.get(src.bin.id) ?? [];
    const primaryRec = recs[0];
    if (!primaryRec) continue;

    const candidate = lowPressure.find(
      (dst) =>
        dst.bin.id !== src.bin.id &&
        dst.qty + Math.ceil(primaryRec.expectedQuantity / 2) <= dst.bin.capacityUnits,
    );
    if (!candidate) continue;

    const moveUnits = Math.max(1, Math.floor(primaryRec.expectedQuantity / 2));
    const projectedSrc = Number((((src.qty - moveUnits) / src.bin.capacityUnits) * 100).toFixed(1));
    const projectedDst = Number((((candidate.qty + moveUnits) / candidate.bin.capacityUnits) * 100).toFixed(1));
    const travelDelta = Number((candidate.distFromDock - src.distFromDock).toFixed(2));

    proposals.push({
      sourceBinId: src.bin.id,
      sourceBinCode: src.bin.code,
      targetBinId: candidate.bin.id,
      targetBinCode: candidate.bin.code,
      skuId: primaryRec.skuId,
      skuCode: primaryRec.skuCode,
      currentUtilizationPct: Number(src.util.toFixed(1)),
      projectedSourceUtilizationPct: projectedSrc,
      projectedTargetUtilizationPct: projectedDst,
      travelDeltaMeters: travelDelta,
      rationale:
        src.util >= 75
          ? `Relieves ${src.util.toFixed(0)}% capacity pressure in ${src.bin.code} by splitting ${moveUnits} units to ${candidate.bin.code}.`
          : `Lowers high-shelf Level ${src.bin.level} stock in ${src.bin.code} to more accessible Level ${candidate.bin.level} bin ${candidate.bin.code}.`,
    });
  }

  return {
    algorithm: 'HEURISTIC_CAPACITY_ACCESSIBILITY',
    overutilizedBinCount: overCount,
    averageUtilizationPct:
      storageBins.length > 0 ? Number((utilSum / storageBins.length).toFixed(1)) : 0,
    proposals: proposals.slice(0, 6),
  };
}

export interface AuditPriorityItem {
  binId: string;
  binCode: string;
  skuId: string;
  skuCode: string;
  score: number;
  daysSinceLastCount: number | null;
  openFindingCount: number;
  historicalDiscrepancyCount: number;
  travelDistanceMeters: number;
  valuationBasis: string;
  reasons: string[];
}

/**
 * Documented multi-criteria audit prioritization.
 * Never invents SKU valuation when sku.unitValueUsd is null.
 */
export function prioritizeAuditTargets(
  bins: Bin[],
  inventory: ExpectedInventoryRecord[],
  skus: Sku[],
  findings: AuditFinding[],
  dockX: number,
  dockZ: number,
  nowMs = Date.now(),
): AuditPriorityItem[] {
  const binMap = new Map(bins.map((b) => [b.id, b]));
  const skuMap = new Map(skus.map((s) => [s.id, s]));

  const items: AuditPriorityItem[] = [];
  for (const rec of inventory) {
    const bin = binMap.get(rec.binId);
    const sku = skuMap.get(rec.skuId);
    if (!bin || !sku) continue;

    const matchingFindings = findings.filter((f) => f.binId === rec.binId && f.skuId === rec.skuId);
    const openCount = matchingFindings.filter(
      (f) => f.state === 'OPEN' || f.state === 'IN_REVIEW' || f.state === 'ESCALATED',
    ).length;
    const histDiscrepancies = matchingFindings.filter(
      (f) => f.findingType === 'MISSING' || f.findingType === 'EXCESS',
    ).length;

    const daysSinceLastCount = rec.lastCountedAt
      ? Math.max(0, Math.round((nowMs - Date.parse(rec.lastCountedAt)) / (1000 * 60 * 60 * 24)))
      : null;

    const travelDistanceMeters = Number(
      Math.hypot(bin.standoffX - dockX, bin.standoffZ - dockZ).toFixed(1),
    );

    let score = 0;
    const reasons: string[] = [];

    if (openCount > 0) {
      score += 40 * Math.min(2, openCount);
      reasons.push(`${openCount} open discrepancy finding(s)`);
    }
    if (histDiscrepancies > 0) {
      score += Math.min(25, histDiscrepancies * 12);
      reasons.push(`${histDiscrepancies} historical variance event(s)`);
    }
    if (daysSinceLastCount === null) {
      score += 24;
      reasons.push('Never physically counted');
    } else if (daysSinceLastCount >= 14) {
      score += Math.min(24, daysSinceLastCount);
      reasons.push(`Last counted ${daysSinceLastCount}d ago`);
    }

    // Only apply valuation weighting if persisted unitValueUsd exists
    let valuationBasis = 'Not available (no SKU valuation recorded)';
    if (sku.unitValueUsd !== null && Number.isFinite(sku.unitValueUsd)) {
      const positionValue = sku.unitValueUsd * rec.expectedQuantity;
      valuationBasis = `$${positionValue.toLocaleString('en-US', { maximumFractionDigits: 0 })} persisted baseline value`;
      if (positionValue >= 5000) {
        score += 15;
        reasons.push(`High persisted position value ($${positionValue.toLocaleString('en-US')})`);
      }
    }

    // Accessibility bonus for closer, ground/mid-level bins (cheaper AMR sweep)
    const accessibilityBonus = Math.max(0, 10 - Math.floor(travelDistanceMeters / 4));
    score += accessibilityBonus;
    if (reasons.length === 0) {
      reasons.push(`Routine cycle check (${travelDistanceMeters}m from AMR dock)`);
    }

    items.push({
      binId: bin.id,
      binCode: bin.code,
      skuId: sku.id,
      skuCode: sku.code,
      score: Math.min(100, Math.round(score)),
      daysSinceLastCount,
      openFindingCount: openCount,
      historicalDiscrepancyCount: histDiscrepancies,
      travelDistanceMeters,
      valuationBasis,
      reasons,
    });
  }

  items.sort((a, b) => b.score - a.score);
  return items;
}
