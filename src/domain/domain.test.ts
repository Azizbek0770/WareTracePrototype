import test from 'node:test';
import assert from 'node:assert/strict';
import { runDeterministicReconciliation, isValidStateTransition } from './reconciliation.js';
import { buildOccupancyGrid, findAStarPath } from './pathfinding.js';
import {
  assignMissionToAmr,
  cancelAmrMission,
  commandReturnToDock,
  createInitialAmrState,
  pauseAmrMission,
  resetAmrToDock,
  resumeAmrMission,
  startAmrMission,
  stepAmrSimulation,
} from './amrStateMachine.js';
import { evaluateRepackaging } from './optimization.js';
import {
  chunkDocumentText,
  LOCAL_EMBEDDING_DIM,
  LOCAL_EMBEDDING_MODEL,
  retrieveRelevantChunks,
  verifyIndexCompatibility,
} from './ragChunker.js';
import { calculateTransparentCostModel } from './analytics.js';
import {
  completeActiveShuttleJobInstantly,
  computeReceivingConveyorGeometry,
  createInitialShuttleState,
  enqueuePutawayJob,
  stepShuttleSimulation,
} from './putawayShuttleMachine.js';
import type { Rack, Warehouse, Zone } from './types.js';

test('reconciliation detects RIX-DEMO A-01 shortage (-2) without counting missing observations as zero', () => {
  const result = runDeterministicReconciliation({
    auditId: 'aud-1',
    auditCode: 'AUD-SIM-001',
    warehouseId: 'wh-rix',
    warehouseCode: 'RIX-DEMO',
    auditMode: 'SIMULATED',
    scopeBinIds: ['bin-a01', 'bin-a02'],
    snapshots: [
      {
        id: 'snap-1',
        auditId: 'aud-1',
        warehouseId: 'wh-rix',
        binId: 'bin-a01',
        binCode: 'A-01',
        skuId: 'sku-001',
        skuCode: 'SKU-001',
        expectedQuantity: 8,
        inventoryRevision: 3,
        capturedAt: '2026-11-27T08:00:00Z',
      },
      {
        id: 'snap-2',
        auditId: 'aud-1',
        warehouseId: 'wh-rix',
        binId: 'bin-a02',
        binCode: 'A-02',
        skuId: 'sku-002',
        skuCode: 'SKU-002',
        expectedQuantity: 12,
        inventoryRevision: 1,
        capturedAt: '2026-11-27T08:00:00Z',
      },
    ],
    observations: [
      {
        id: 'obs-1',
        auditId: 'aud-1',
        warehouseId: 'wh-rix',
        eventId: 'evt-sim-1',
        source: 'SIMULATED_AMR',
        deviceId: 'AMR-T01',
        binId: 'bin-a01',
        binCode: 'A-01',
        skuId: 'sku-001',
        skuCode: 'SKU-001',
        observedQuantity: 6,
        actor: 'Elena Rostova',
        handlingUnitCode: null,
        observedAt: '2026-11-27T08:05:00Z',
        notes: null,
        origin: 'SIMULATED',
      },
    ],
    currentInventory: [
      {
        id: 'inv-1',
        warehouseId: 'wh-rix',
        binId: 'bin-a01',
        binCode: 'A-01',
        skuId: 'sku-001',
        skuCode: 'SKU-001',
        skuName: 'Industrial Servo Drive 48V',
        expectedQuantity: 8,
        quarantinedQuantity: 0,
        revision: 3,
        lastCountedAt: null,
        updatedAt: '2026-11-27T08:00:00Z',
      },
    ],
    handlingUnits: [],
    recentTransactionsByBinSku: { 'bin-a01::sku-001': ['tx-100'] },
    skuNamesById: { 'sku-001': 'Industrial Servo Drive 48V', 'sku-002': 'Optical Safety Relay' },
    binCodesById: { 'bin-a01': 'A-01', 'bin-a02': 'A-02' },
    nowIso: '2026-11-27T08:06:00Z',
  });

  const shortage = result.findings.find((f) => f.binCode === 'A-01' && f.findingType === 'MISSING');
  assert.ok(shortage, 'Expected MISSING finding for A-01');
  assert.equal(shortage.expectedQuantity, 8);
  assert.equal(shortage.observedQuantity, 6);
  assert.equal(shortage.discrepancy, -2);
  assert.equal(shortage.source, 'SIMULATED_AMR');

  // Bin A-02 had no observation: must be INCOMPLETE_COVERAGE with observedQuantity = null (NOT 0!)
  const coverage = result.findings.find((f) => f.binCode === 'A-02');
  assert.ok(coverage, 'Expected INCOMPLETE_COVERAGE finding for unobserved A-02');
  assert.equal(coverage.findingType, 'INCOMPLETE_COVERAGE');
  assert.equal(coverage.observedQuantity, null);
  assert.equal(coverage.discrepancy, null);
});

test('reconciliation detects stale snapshot revisions and misplaced handling units', () => {
  const result = runDeterministicReconciliation({
    auditId: 'aud-2',
    auditCode: 'AUD-LIVE-002',
    warehouseId: 'wh-rix',
    warehouseCode: 'RIX-DEMO',
    auditMode: 'LIVE',
    scopeBinIds: ['bin-a01'],
    snapshots: [
      {
        id: 'snap-1',
        auditId: 'aud-2',
        warehouseId: 'wh-rix',
        binId: 'bin-a01',
        binCode: 'A-01',
        skuId: 'sku-001',
        skuCode: 'SKU-001',
        expectedQuantity: 8,
        inventoryRevision: 2,
        capturedAt: '2026-11-27T08:00:00Z',
      },
    ],
    observations: [
      {
        id: 'obs-2',
        auditId: 'aud-2',
        warehouseId: 'wh-rix',
        eventId: 'evt-live-2',
        source: 'HANDHELD_SCANNER',
        deviceId: 'HH-04',
        binId: 'bin-a01',
        binCode: 'A-01',
        skuId: 'sku-001',
        skuCode: 'SKU-001',
        observedQuantity: 8,
        actor: 'Marcus Chen',
        handlingUnitCode: 'HU-RIX-1002',
        observedAt: '2026-11-27T08:10:00Z',
        notes: null,
        origin: 'LIVE',
      },
    ],
    currentInventory: [
      {
        id: 'inv-1',
        warehouseId: 'wh-rix',
        binId: 'bin-a01',
        binCode: 'A-01',
        skuId: 'sku-001',
        skuCode: 'SKU-001',
        skuName: 'Industrial Servo Drive 48V',
        expectedQuantity: 8,
        quarantinedQuantity: 0,
        revision: 4, // Advanced past snapshot revision 2
        lastCountedAt: null,
        updatedAt: '2026-11-27T08:09:00Z',
      },
    ],
    handlingUnits: [
      {
        id: 'hu-2',
        huCode: 'HU-RIX-1002',
        barcode: '4750001002',
        warehouseId: 'wh-rix',
        binId: 'bin-b01',
        binCode: 'B-01',
        skuId: 'sku-001',
        skuCode: 'SKU-001',
        skuName: 'Industrial Servo Drive 48V',
        quantity: 4,
        status: 'AVAILABLE',
        lotNumber: 'LOT-26A',
        receivedAt: '2026-11-20T10:00:00Z',
        updatedAt: '2026-11-20T10:00:00Z',
      },
    ],
    recentTransactionsByBinSku: {},
    skuNamesById: { 'sku-001': 'Industrial Servo Drive 48V' },
    binCodesById: { 'bin-a01': 'A-01', 'bin-b01': 'B-01' },
    nowIso: '2026-11-27T08:11:00Z',
  });

  assert.ok(result.findings.some((f) => f.findingType === 'STALE_SNAPSHOT'));
  assert.ok(result.findings.some((f) => f.findingType === 'MISPLACED_HU'));
  assert.equal(isValidStateTransition('RESOLVED', 'ACKNOWLEDGE').valid, false);
});

test('A* pathfinding routes around storage racks and rejects blocked destinations', () => {
  const wh: Warehouse = {
    id: 'wh-1',
    code: 'RIX-DEMO',
    name: 'Riga Fulfillment Demo',
    facilityLocation: 'Riga, LV',
    widthMeters: 24,
    depthMeters: 18,
    dockX: -9.5,
    dockZ: 6.5,
    createdAt: '2026-11-01T00:00:00Z',
  };
  const racks: Rack[] = [
    {
      id: 'r-1',
      warehouseId: 'wh-1',
      zoneId: 'z-1',
      code: 'R-A',
      aisle: 'Aisle 1',
      posX: -4,
      posZ: -1,
      width: 2,
      depth: 8,
      levels: 3,
      facing: 'EAST',
    },
  ];
  const grid = buildOccupancyGrid(wh, racks, 1.0, 0.35);

  const validRoute = findAStarPath(grid, { x: -9.5, z: 6.5 }, { x: -1.5, z: -2.5 });
  assert.equal(validRoute.reachable, true);
  assert.ok(validRoute.waypoints.length >= 2);
  assert.ok(validRoute.totalDistanceMeters > 5);

  // Inside rack footprint should be rejected
  const blockedRoute = findAStarPath(grid, { x: -9.5, z: 6.5 }, { x: -4, z: -1 });
  assert.equal(blockedRoute.reachable, false);
  assert.ok(blockedRoute.error);
});

test('AMR state machine traverses full lifecycle and respects pause, resume, cancel, return, reset', () => {
  let state = createInitialAmrState(-9.5, 6.5, 'AMR-T01');
  assert.equal(state.state, 'IDLE');

  state = assignMissionToAmr(state, {
    missionId: 'm-1',
    missionCode: 'MSN-001',
    auditId: 'aud-1',
    targetBinId: 'bin-a01',
    targetBinCode: 'A-01',
    targetBinPos: { x: -4, y: 2.2, z: -2.5 },
    targetSkuId: 'sku-001',
    targetSkuCode: 'SKU-001',
    expectedQuantity: 8,
    simulatedObservedQuantity: 6,
    targetHandlingUnitCode: 'HU-RIX-1001',
    waypoints: [
      { x: -9.5, z: 6.5, gridX: 2, gridZ: 15 },
      { x: -1.5, z: -2.5, gridX: 10, gridZ: 6 },
    ],
    plannedDistanceMeters: 12.04,
  });
  assert.equal(state.state, 'MISSION_ASSIGNED');

  state = startAmrMission(state);
  assert.equal(state.state, 'NAVIGATING');

  state = pauseAmrMission(state);
  assert.equal(state.state, 'PAUSED');
  state = resumeAmrMission(state);
  assert.equal(state.state, 'NAVIGATING');

  // Step until OBSERVATION_READY
  for (let i = 0; i < 200 && state.state !== 'OBSERVATION_READY'; i++) {
    state = stepAmrSimulation(state, 0.2, 'wh-rix', 'Elena Rostova');
  }
  assert.equal(state.state, 'OBSERVATION_READY');
  assert.ok(state.observation);
  assert.equal(state.observation.observedQuantity, 6);
  assert.equal(state.observation.submitted, false, 'Must never auto-submit observation');

  state = commandReturnToDock(state, [
    { x: state.x, z: state.z, gridX: 10, gridZ: 6 },
    { x: -9.5, z: 6.5, gridX: 2, gridZ: 15 },
  ]);
  assert.equal(state.state, 'RETURNING');

  state = cancelAmrMission(state);
  assert.equal(state.state, 'CANCELLED');

  state = resetAmrToDock(state);
  assert.equal(state.state, 'IDLE');
  assert.equal(state.x, -9.5);
});

test('repackaging optimization validates dimensions and rejects impossible weights', () => {
  const invalid = evaluateRepackaging({
    itemLengthCm: -10,
    itemWidthCm: 10,
    itemHeightCm: 10,
    itemWeightKg: 1,
    quantity: 10,
    fragile: false,
    maxCartonWeightKg: 25,
  });
  assert.equal(invalid.valid, false);

  const valid = evaluateRepackaging({
    itemLengthCm: 18,
    itemWidthCm: 12,
    itemHeightCm: 10,
    itemWeightKg: 1.4,
    quantity: 24,
    fragile: true,
    maxCartonWeightKg: 25,
  });
  assert.equal(valid.valid, true);
  assert.ok(valid.recommendedScenario?.feasible);
  assert.equal(valid.algorithm, 'HEURISTIC_3D_ORIENTATION_FIT');
});

test('RAG chunker preserves line provenance, retrieves SOP guidance, and rejects mismatched indexes', () => {
  const docText = `# SOP-INV-04 Inventory Shortage Investigation
1. Immediate Verification
Verify bin barcode and SKU code physically before proposing adjustments.
Check adjacent rack bays for mis-putaway stock.

2. Supervisor Escalation
Record all findings in the append-only review queue. Never mutate expected stock automatically.`;

  const chunks = chunkDocumentText(docText);
  assert.ok(chunks.length >= 2);
  assert.equal(chunks[0].lineStart, 1);

  const corpus = chunks.map((c, idx) => ({
    id: `chk-${idx}`,
    documentId: 'doc-1',
    documentTitle: 'SOP-INV-04',
    filename: 'sop-inv-04.md',
    sectionHeading: c.sectionHeading,
    lineStart: c.lineStart,
    lineEnd: c.lineEnd,
    content: c.content,
    embedding: c.embedding,
    embeddingModel: LOCAL_EMBEDDING_MODEL,
    embeddingDim: LOCAL_EMBEDDING_DIM,
  }));

  const search = retrieveRelevantChunks('shortage investigation bin barcode mis-putaway', corpus, 3);
  assert.equal(search.compatible, true);
  assert.ok(search.results.length >= 1);

  const badIndex = verifyIndexCompatibility([
    { embeddingModel: 'legacy-384d-model', embeddingDim: 384 },
  ]);
  assert.equal(badIndex.compatible, false);
});

test('transparent cost model separates gross potential labour value from net monthly impact', () => {
  const result = calculateTransparentCostModel({
    labourCostPerHourUsd: 35,
    monthlyInvestigations: 120,
    baselineDurationMinutes: 45,
    proposedDurationMinutes: 15,
    monthlyOperatingExpenseUsd: 1200,
  });
  assert.equal(result.valid, true);
  assert.equal(result.hoursSavedPerMonth, 60);
  assert.equal(result.grossMonthlyLabourValueUsd, 2100);
  assert.equal(result.netMonthlyImpactUsd, 900);
});

test('putaway shuttle & conveyor stay stationary when idle, move once on RECEIVE_ONLY, and deliver to target aisle/bin on PUTAWAY', () => {
  const wh: Warehouse = {
    id: 'wh-rix',
    code: 'RIX-DEMO',
    name: 'Riga Industrial Fulfillment Hub',
    facilityLocation: 'Riga, LV',
    widthMeters: 36,
    depthMeters: 24,
    dockX: -14.5,
    dockZ: 9.0,
    createdAt: '2026-11-27T07:30:00Z',
  };
  const zones: Zone[] = [
    {
      id: 'zone-rcv',
      warehouseId: 'wh-rix',
      code: 'Z-RCV',
      name: 'Inbound Receiving Dock',
      zoneType: 'RECEIVING',
      minX: -16.5,
      maxX: -6.5,
      minZ: 5.5,
      maxZ: 10.5,
    },
  ];
  const racks: Rack[] = [
    {
      id: 'rack-c',
      warehouseId: 'wh-rix',
      zoneId: 'zone-stg-b',
      code: 'R-C',
      aisle: 'Aisle 2',
      posX: -2.0,
      posZ: -3.5,
      width: 1.6,
      depth: 9.6,
      levels: 3,
      facing: 'EAST',
    },
  ];

  // 1. Idle state: parked empty at Receiving pickup bay, zero infinite motion
  const geom = computeReceivingConveyorGeometry(wh, zones);
  let shuttle = createInitialShuttleState(wh, zones, 0);
  assert.equal(shuttle.phase, 'IDLE');
  assert.equal(shuttle.carryingCargo, false);
  assert.equal(shuttle.conveyorBeltRunning, false);
  assert.equal(shuttle.conveyorCartonVisible, false);
  assert.equal(shuttle.activeRouteWaypoints.length, 0);
  assert.equal(shuttle.x, geom.pickupX);
  assert.equal(shuttle.z, geom.pickupZ);

  // Stepping while idle must NOT move shuttle or conveyor
  const afterIdleStep = stepShuttleSimulation(shuttle, 0.2, wh, racks);
  assert.equal(afterIdleStep.x, geom.pickupX);
  assert.equal(afterIdleStep.z, geom.pickupZ);
  assert.equal(afterIdleStep.phase, 'IDLE');

  // 2. RECEIVE_ONLY rolls one carton to conveyor discharge stop, then stops cleanly with shuttle empty
  shuttle = enqueuePutawayJob(
    shuttle,
    {
      jobId: 'job-rcv-1',
      warehouseId: wh.id,
      mode: 'RECEIVE_ONLY',
      huCode: 'HU-RIX-5001',
      skuCode: 'SKU-001',
      quantity: 4,
      targetBinId: 'bin-rcv-01',
      targetBinCode: 'RCV-01',
      targetAisle: 'Receiving Lane',
      targetBinPos: null,
      targetStandoff: null,
    },
    wh,
    racks,
  );
  assert.equal(shuttle.phase, 'CONVEYOR_INFEED');
  assert.equal(shuttle.conveyorBeltRunning, true);
  assert.equal(shuttle.carryingCargo, false);

  shuttle = completeActiveShuttleJobInstantly(shuttle, wh, racks);
  assert.equal(shuttle.phase, 'IDLE');
  assert.equal(shuttle.conveyorBeltRunning, false);
  assert.equal(shuttle.conveyorCartonVisible, true);
  assert.equal(shuttle.conveyorCartonProgress, 1);
  assert.equal(shuttle.carryingCargo, false);

  // 3. PUTAWAY executes full A* aisle transport, lifts to C-02 Level 2 (2.05m), places cargo, and returns empty
  shuttle = enqueuePutawayJob(
    shuttle,
    {
      jobId: 'job-put-1',
      warehouseId: wh.id,
      mode: 'PUTAWAY',
      huCode: 'HU-RIX-5002',
      skuCode: 'SKU-002',
      quantity: 6,
      targetBinId: 'bin-c02',
      targetBinCode: 'C-02',
      targetAisle: 'Aisle 2',
      targetBinPos: { x: -2.0, y: 2.05, z: -3.5 },
      targetStandoff: { x: 0.75, z: -3.5 },
    },
    wh,
    racks,
  );

  const visitedPhases = new Set<string>([shuttle.phase]);
  let sawCarryingDuringTransport = false;
  let sawEmptyDuringReturn = false;
  let maxLiftHeight = 0;

  for (let i = 0; i < 400 && shuttle.phase !== 'IDLE'; i++) {
    shuttle = stepShuttleSimulation(shuttle, 0.15, wh, racks);
    visitedPhases.add(shuttle.phase);
    if (shuttle.phase === 'TRANSPORTING' && shuttle.carryingCargo) {
      sawCarryingDuringTransport = true;
    }
    if (shuttle.phase === 'RETURNING' && !shuttle.carryingCargo) {
      sawEmptyDuringReturn = true;
    }
    maxLiftHeight = Math.max(maxLiftHeight, shuttle.liftHeightMeters);
  }

  assert.equal(shuttle.phase, 'IDLE');
  assert.equal(shuttle.carryingCargo, false, 'Shuttle must park empty after placing box');
  assert.equal(shuttle.activeRouteWaypoints.length, 0, 'Active putaway route must clear when parked idle');
  assert.equal(shuttle.x, geom.pickupX);
  assert.equal(shuttle.z, geom.pickupZ);
  assert.equal(sawCarryingDuringTransport, true, 'Shuttle must carry carton during aisle transport');
  assert.equal(sawEmptyDuringReturn, true, 'Shuttle must return empty after placing carton');
  assert.ok(maxLiftHeight >= 1.9, `Expected scissor lift to elevate to Level 2 shelf (~1.93m), got ${maxLiftHeight}`);
  for (const required of ['CONVEYOR_INFEED', 'LOADING', 'TRANSPORTING', 'ALIGNING', 'LIFTING', 'PLACING', 'LOWERING', 'RETURNING']) {
    assert.ok(visitedPhases.has(required), `Expected shuttle lifecycle to visit phase ${required}`);
  }
});

