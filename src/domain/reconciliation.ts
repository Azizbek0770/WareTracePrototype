import type {
  AuditFinding,
  AuditSnapshot,
  DataOrigin,
  ExpectedInventoryRecord,
  FindingSeverity,
  FindingType,
  HandlingUnit,
  StockObservation,
} from './types.js';

export interface ReconciliationInput {
  auditId: string;
  auditCode: string;
  warehouseId: string;
  warehouseCode: string;
  auditMode: DataOrigin;
  scopeBinIds: string[];
  snapshots: AuditSnapshot[];
  observations: StockObservation[];
  currentInventory: ExpectedInventoryRecord[];
  handlingUnits: HandlingUnit[];
  recentTransactionsByBinSku: Record<string, string[]>;
  skuNamesById: Record<string, string>;
  binCodesById: Record<string, string>;
  nowIso: string;
}

export interface ComputedFindingDraft {
  ruleId: string;
  binId: string;
  binCode: string;
  skuId: string;
  skuCode: string;
  skuName: string;
  handlingUnitCode: string | null;
  expectedQuantity: number;
  observedQuantity: number | null;
  discrepancy: number | null;
  findingType: FindingType;
  severity: FindingSeverity;
  priorityScore: number;
  source: StockObservation['source'] | 'SYSTEM';
  origin: DataOrigin;
  observationEventId: string | null;
  deviceId: string | null;
  supportingTransactionIds: string[];
  suggestedSteps: string[];
}

export interface ReconciliationSummary {
  findings: ComputedFindingDraft[];
  observedPositions: number;
  scopedPositions: number;
  coverageRatio: number;
  shortageCount: number;
  excessCount: number;
  matchCount: number;
  staleSnapshotCount: number;
}

/**
 * Deterministic inventory reconciliation engine.
 *
 * Core invariants:
 * 1. An observation is NOT an inventory correction. This engine never mutates expected stock.
 * 2. Missing observations are NEVER interpreted as a physical count of zero.
 *    Instead, unobserved scoped positions emit INCOMPLETE_COVERAGE.
 * 3. Misplacement findings require an explicit matching HU identifier registered to a different bin.
 * 4. Numerical discrepancy = observed_quantity - expected_quantity.
 */
export function runDeterministicReconciliation(
  input: ReconciliationInput,
): ReconciliationSummary {
  const findings: ComputedFindingDraft[] = [];

  const snapshotByKey = new Map<string, AuditSnapshot>();
  for (const snap of input.snapshots) {
    snapshotByKey.set(`${snap.binId}::${snap.skuId}`, snap);
  }

  const currentInvByKey = new Map<string, ExpectedInventoryRecord>();
  for (const rec of input.currentInventory) {
    currentInvByKey.set(`${rec.binId}::${rec.skuId}`, rec);
  }

  const huByCode = new Map<string, HandlingUnit>();
  for (const hu of input.handlingUnits) {
    huByCode.set(hu.huCode.toUpperCase(), hu);
  }

  // Group observations by (binId, skuId), keeping latest observation per position
  const latestObsByKey = new Map<string, StockObservation>();
  for (const obs of input.observations) {
    const key = `${obs.binId}::${obs.skuId}`;
    const existing = latestObsByKey.get(key);
    if (!existing || obs.observedAt >= existing.observedAt) {
      latestObsByKey.set(key, obs);
    }
  }

  let shortageCount = 0;
  let excessCount = 0;
  let matchCount = 0;
  let staleSnapshotCount = 0;

  // 1. Check all observed positions against frozen snapshots
  for (const [key, obs] of latestObsByKey.entries()) {
    const snap = snapshotByKey.get(key);
    const currentInv = currentInvByKey.get(key);
    const txIds = input.recentTransactionsByBinSku[key] ?? [];
    const skuName = input.skuNamesById[obs.skuId] ?? obs.skuCode;

    // Detect stale snapshot if inventory revision advanced since audit started
    if (snap && currentInv && currentInv.revision > snap.inventoryRevision) {
      staleSnapshotCount += 1;
      findings.push({
        ruleId: 'RULE-STALE-REV-001',
        binId: obs.binId,
        binCode: obs.binCode,
        skuId: obs.skuId,
        skuCode: obs.skuCode,
        skuName,
        handlingUnitCode: obs.handlingUnitCode,
        expectedQuantity: snap.expectedQuantity,
        observedQuantity: obs.observedQuantity,
        discrepancy: obs.observedQuantity - snap.expectedQuantity,
        findingType: 'STALE_SNAPSHOT',
        severity: 'MEDIUM',
        priorityScore: 65,
        source: obs.source,
        origin: obs.origin,
        observationEventId: obs.eventId,
        deviceId: obs.deviceId,
        supportingTransactionIds: txIds,
        suggestedSteps: [
          `Inventory revision advanced from rev.${snap.inventoryRevision} to rev.${currentInv.revision} after audit snapshot.`,
          'Verify transactions posted after audit start before approving any discrepancy action.',
          'Recount bin if movement occurred concurrently with observation.',
        ],
      });
    }

    // Handling Unit verification when HU identifier is present on the observation
    if (obs.handlingUnitCode) {
      const normalizedHu = obs.handlingUnitCode.trim().toUpperCase();
      const registeredHu = huByCode.get(normalizedHu);
      if (!registeredHu) {
        findings.push({
          ruleId: 'RULE-HU-UNREG-002',
          binId: obs.binId,
          binCode: obs.binCode,
          skuId: obs.skuId,
          skuCode: obs.skuCode,
          skuName,
          handlingUnitCode: obs.handlingUnitCode,
          expectedQuantity: snap?.expectedQuantity ?? 0,
          observedQuantity: obs.observedQuantity,
          discrepancy: obs.observedQuantity - (snap?.expectedQuantity ?? 0),
          findingType: 'UNREGISTERED_HU',
          severity: 'HIGH',
          priorityScore: 84,
          source: obs.source,
          origin: obs.origin,
          observationEventId: obs.eventId,
          deviceId: obs.deviceId,
          supportingTransactionIds: txIds,
          suggestedSteps: [
            `Handling unit ${obs.handlingUnitCode} was observed in ${obs.binCode} but does not exist in receiving records.`,
            'Inspect physical label and cross-check receiving dock logs for unposted receipts.',
            'Do not put away or adjust stock until receiving verifies origin.',
          ],
        });
      } else if (registeredHu.binId && registeredHu.binId !== obs.binId) {
        findings.push({
          ruleId: 'RULE-HU-MISPLACED-003',
          binId: obs.binId,
          binCode: obs.binCode,
          skuId: obs.skuId,
          skuCode: obs.skuCode,
          skuName,
          handlingUnitCode: registeredHu.huCode,
          expectedQuantity: snap?.expectedQuantity ?? 0,
          observedQuantity: obs.observedQuantity,
          discrepancy: obs.observedQuantity - (snap?.expectedQuantity ?? 0),
          findingType: 'MISPLACED_HU',
          severity: 'HIGH',
          priorityScore: 86,
          source: obs.source,
          origin: obs.origin,
          observationEventId: obs.eventId,
          deviceId: obs.deviceId,
          supportingTransactionIds: txIds,
          suggestedSteps: [
            `Registered HU ${registeredHu.huCode} is assigned to bin ${registeredHu.binCode ?? registeredHu.binId} but observed in ${obs.binCode}.`,
            'Verify whether an unrecorded transfer occurred between bins.',
            'Confirm physical SKU match before authorizing bin relocation.',
          ],
        });
      }
    }

    // Incorrect bin association: observed SKU not in expected snapshot for this bin
    if (!snap) {
      if (obs.observedQuantity > 0) {
        excessCount += 1;
        findings.push({
          ruleId: 'RULE-BIN-ASSOC-004',
          binId: obs.binId,
          binCode: obs.binCode,
          skuId: obs.skuId,
          skuCode: obs.skuCode,
          skuName,
          handlingUnitCode: obs.handlingUnitCode,
          expectedQuantity: 0,
          observedQuantity: obs.observedQuantity,
          discrepancy: obs.observedQuantity,
          findingType: 'INCORRECT_BIN_ASSOCIATION',
          severity: 'HIGH',
          priorityScore: 80,
          source: obs.source,
          origin: obs.origin,
          observationEventId: obs.eventId,
          deviceId: obs.deviceId,
          supportingTransactionIds: txIds,
          suggestedSteps: [
            `Observed ${obs.observedQuantity} units of ${obs.skuCode} in ${obs.binCode}, where no baseline stock was expected.`,
            'Check neighboring bins in the same aisle for a corresponding shortage.',
            'Verify recent putaway transactions for mis-scanned location labels.',
          ],
        });
      }
      continue;
    }

    const discrepancy = obs.observedQuantity - snap.expectedQuantity;
    if (discrepancy < 0) {
      shortageCount += 1;
      const absDiff = Math.abs(discrepancy);
      const severity: FindingSeverity =
        absDiff >= 5 || (snap.expectedQuantity > 0 && absDiff / snap.expectedQuantity >= 0.25)
          ? 'CRITICAL'
          : 'HIGH';
      findings.push({
        ruleId: 'RULE-QTY-SHORTAGE-005',
        binId: obs.binId,
        binCode: obs.binCode,
        skuId: obs.skuId,
        skuCode: obs.skuCode,
        skuName,
        handlingUnitCode: obs.handlingUnitCode,
        expectedQuantity: snap.expectedQuantity,
        observedQuantity: obs.observedQuantity,
        discrepancy,
        findingType: 'MISSING',
        severity,
        priorityScore: Math.min(99, 72 + absDiff * 6),
        source: obs.source,
        origin: obs.origin,
        observationEventId: obs.eventId,
        deviceId: obs.deviceId,
        supportingTransactionIds: txIds,
        suggestedSteps: [
          `Confirm physical count of ${obs.skuCode} at ${obs.binCode} (expected ${snap.expectedQuantity}, observed ${obs.observedQuantity}, variance ${discrepancy}).`,
          'Inspect adjacent bins in the same rack bay and lower/upper shelf levels for mis-putaway units.',
          'Review recent pick and transfer transactions against shipping manifests and quarantine holds.',
          'Escalate to supervisor for approved cycle-count resolution; do not alter expected stock automatically.',
        ],
      });
    } else if (discrepancy > 0) {
      excessCount += 1;
      findings.push({
        ruleId: 'RULE-QTY-EXCESS-006',
        binId: obs.binId,
        binCode: obs.binCode,
        skuId: obs.skuId,
        skuCode: obs.skuCode,
        skuName,
        handlingUnitCode: obs.handlingUnitCode,
        expectedQuantity: snap.expectedQuantity,
        observedQuantity: obs.observedQuantity,
        discrepancy,
        findingType: 'EXCESS',
        severity: discrepancy >= 5 ? 'HIGH' : 'MEDIUM',
        priorityScore: Math.min(92, 60 + discrepancy * 4),
        source: obs.source,
        origin: obs.origin,
        observationEventId: obs.eventId,
        deviceId: obs.deviceId,
        supportingTransactionIds: txIds,
        suggestedSteps: [
          `Verify unit count and SKU barcode at ${obs.binCode} (+${discrepancy} above expected ${snap.expectedQuantity}).`,
          'Check for unposted return-to-stock or duplicate putaway from receiving.',
          'Cross-check shortage findings for the same SKU in nearby bins.',
        ],
      });
    } else {
      matchCount += 1;
    }
  }

  // 2. Check unobserved snapshots within scope -> INCOMPLETE_COVERAGE (never count as zero!)
  const scopedSnapshots = input.snapshots.filter(
    (s) => input.scopeBinIds.length === 0 || input.scopeBinIds.includes(s.binId),
  );
  for (const snap of scopedSnapshots) {
    const key = `${snap.binId}::${snap.skuId}`;
    if (!latestObsByKey.has(key)) {
      const skuName = input.skuNamesById[snap.skuId] ?? snap.skuCode;
      findings.push({
        ruleId: 'RULE-COVERAGE-007',
        binId: snap.binId,
        binCode: snap.binCode,
        skuId: snap.skuId,
        skuCode: snap.skuCode,
        skuName,
        handlingUnitCode: null,
        expectedQuantity: snap.expectedQuantity,
        observedQuantity: null,
        discrepancy: null,
        findingType: 'INCOMPLETE_COVERAGE',
        severity: 'LOW',
        priorityScore: 35,
        source: 'SYSTEM',
        origin: input.auditMode,
        observationEventId: null,
        deviceId: null,
        supportingTransactionIds: input.recentTransactionsByBinSku[key] ?? [],
        suggestedSteps: [
          `No observation was recorded for ${snap.skuCode} in ${snap.binCode}.`,
          'Missing observations are NOT treated as a zero physical count.',
          'Dispatch operator or AMR mission to complete coverage before closing audit.',
        ],
      });
    }
  }

  // Sort by highest priority first
  findings.sort((a, b) => b.priorityScore - a.priorityScore);

  const scopedPositions = scopedSnapshots.length;
  const observedScoped = scopedSnapshots.filter((s) =>
    latestObsByKey.has(`${s.binId}::${s.skuId}`),
  ).length;
  const coverageRatio = scopedPositions > 0 ? observedScoped / scopedPositions : 1;

  return {
    findings,
    observedPositions: latestObsByKey.size,
    scopedPositions,
    coverageRatio,
    shortageCount,
    excessCount,
    matchCount,
    staleSnapshotCount,
  };
}

export function isValidStateTransition(
  current: AuditFinding['state'],
  action:
    | 'ACKNOWLEDGE'
    | 'ASSIGN_INVESTIGATOR'
    | 'REQUEST_RECOUNT'
    | 'APPROVE_ADJUSTMENT_PROPOSAL'
    | 'ESCALATE_SUPERVISOR'
    | 'MARK_RESOLVED'
    | 'DISMISS_FALSE_POSITIVE',
): { valid: boolean; nextState: AuditFinding['state']; reason?: string } {
  if (current === 'RESOLVED' || current === 'DISMISSED') {
    return {
      valid: false,
      nextState: current,
      reason: `Finding is already closed in state ${current}.`,
    };
  }
  switch (action) {
    case 'ACKNOWLEDGE':
    case 'ASSIGN_INVESTIGATOR':
    case 'REQUEST_RECOUNT':
      return { valid: true, nextState: 'IN_REVIEW' };
    case 'ESCALATE_SUPERVISOR':
      return { valid: true, nextState: 'ESCALATED' };
    case 'APPROVE_ADJUSTMENT_PROPOSAL':
    case 'MARK_RESOLVED':
      return { valid: true, nextState: 'RESOLVED' };
    case 'DISMISS_FALSE_POSITIVE':
      return { valid: true, nextState: 'DISMISSED' };
  }
}
