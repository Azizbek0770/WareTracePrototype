import type { AmrState, RobotWaypoint, SimulatedSensorPayload } from './types.js';

export interface AmrEventLogEntry {
  timestamp: string;
  state: AmrState;
  message: string;
}

export interface AmrRuntimeState {
  missionId: string | null;
  missionCode: string | null;
  robotId: string;
  auditId: string | null;
  state: AmrState;
  pausedFromState: AmrState | null;
  errorMessage: string | null;
  dockX: number;
  dockZ: number;
  x: number;
  z: number;
  headingRad: number;
  mastHeightMeters: number;
  targetMastHeightMeters: number;
  targetBinId: string | null;
  targetBinCode: string | null;
  targetBinPos: { x: number; y: number; z: number } | null;
  targetSkuId: string | null;
  targetSkuCode: string | null;
  expectedQuantityAtTarget: number;
  simulatedObservedQuantity: number;
  targetHandlingUnitCode: string | null;
  waypoints: RobotWaypoint[];
  currentWaypointIndex: number;
  plannedDistanceMeters: number;
  traveledDistanceMeters: number;
  elapsedSeconds: number;
  scanProgress: number;
  observation: SimulatedSensorPayload | null;
  eventHistory: AmrEventLogEntry[];
}

export const AMR_MIN_MAST_HEIGHT = 0.55;
export const AMR_CRUISE_SPEED_MPS = 2.4;
export const AMR_MAST_SPEED_MPS = 0.85;
export const AMR_SCAN_DURATION_SEC = 1.6;

export function createInitialAmrState(
  dockX: number,
  dockZ: number,
  robotId = 'AMR-T01',
): AmrRuntimeState {
  return {
    missionId: null,
    missionCode: null,
    robotId,
    auditId: null,
    state: 'IDLE',
    pausedFromState: null,
    errorMessage: null,
    dockX,
    dockZ,
    x: dockX,
    z: dockZ,
    headingRad: 0,
    mastHeightMeters: AMR_MIN_MAST_HEIGHT,
    targetMastHeightMeters: AMR_MIN_MAST_HEIGHT,
    targetBinId: null,
    targetBinCode: null,
    targetBinPos: null,
    targetSkuId: null,
    targetSkuCode: null,
    expectedQuantityAtTarget: 0,
    simulatedObservedQuantity: 0,
    targetHandlingUnitCode: null,
    waypoints: [],
    currentWaypointIndex: 0,
    plannedDistanceMeters: 0,
    traveledDistanceMeters: 0,
    elapsedSeconds: 0,
    scanProgress: 0,
    observation: null,
    eventHistory: [
      {
        timestamp: new Date().toISOString(),
        state: 'IDLE',
        message: `${robotId} docked at (${dockX.toFixed(1)}, ${dockZ.toFixed(1)}) — ready for simulated audit assignment.`,
      },
    ],
  };
}

function appendEvent(
  history: AmrEventLogEntry[],
  state: AmrState,
  message: string,
  nowIso: string,
): AmrEventLogEntry[] {
  return [...history.slice(-39), { timestamp: nowIso, state, message }];
}

export interface AssignMissionParams {
  missionId: string;
  missionCode: string;
  auditId: string | null;
  targetBinId: string;
  targetBinCode: string;
  targetBinPos: { x: number; y: number; z: number };
  targetSkuId: string;
  targetSkuCode: string;
  expectedQuantity: number;
  simulatedObservedQuantity: number;
  targetHandlingUnitCode: string | null;
  waypoints: RobotWaypoint[];
  plannedDistanceMeters: number;
  nowIso?: string;
}

export function assignMissionToAmr(
  prev: AmrRuntimeState,
  params: AssignMissionParams,
): AmrRuntimeState {
  const nowIso = params.nowIso ?? new Date().toISOString();
  if (params.waypoints.length === 0) {
    return {
      ...prev,
      state: 'ERROR',
      errorMessage: 'Route planning failed: no navigable aisle waypoints available.',
      eventHistory: appendEvent(
        prev.eventHistory,
        'ERROR',
        `Cannot assign mission to ${params.targetBinCode}: no navigable route.`,
        nowIso,
      ),
    };
  }

  return {
    ...prev,
    missionId: params.missionId,
    missionCode: params.missionCode,
    auditId: params.auditId,
    state: 'MISSION_ASSIGNED',
    pausedFromState: null,
    errorMessage: null,
    targetBinId: params.targetBinId,
    targetBinCode: params.targetBinCode,
    targetBinPos: params.targetBinPos,
    targetSkuId: params.targetSkuId,
    targetSkuCode: params.targetSkuCode,
    expectedQuantityAtTarget: params.expectedQuantity,
    simulatedObservedQuantity: params.simulatedObservedQuantity,
    targetHandlingUnitCode: params.targetHandlingUnitCode,
    targetMastHeightMeters: Math.max(AMR_MIN_MAST_HEIGHT, Math.min(4.2, params.targetBinPos.y)),
    waypoints: params.waypoints,
    currentWaypointIndex: 0,
    plannedDistanceMeters: params.plannedDistanceMeters,
    traveledDistanceMeters: 0,
    elapsedSeconds: 0,
    scanProgress: 0,
    observation: null,
    eventHistory: appendEvent(
      prev.eventHistory,
      'MISSION_ASSIGNED',
      `Assigned ${params.missionCode} → Bin ${params.targetBinCode} (${params.waypoints.length} waypoints, ${params.plannedDistanceMeters.toFixed(1)}m).`,
      nowIso,
    ),
  };
}

export function startAmrMission(prev: AmrRuntimeState, nowIso = new Date().toISOString()): AmrRuntimeState {
  if (prev.state !== 'MISSION_ASSIGNED' && prev.state !== 'PLANNING') {
    return prev;
  }
  return {
    ...prev,
    state: 'NAVIGATING',
    currentWaypointIndex: Math.min(1, prev.waypoints.length - 1),
    eventHistory: appendEvent(
      prev.eventHistory,
      'NAVIGATING',
      `Departing dock along A* aisle route toward ${prev.targetBinCode}.`,
      nowIso,
    ),
  };
}

export function pauseAmrMission(prev: AmrRuntimeState, nowIso = new Date().toISOString()): AmrRuntimeState {
  const pausable: AmrState[] = [
    'PLANNING',
    'NAVIGATING',
    'ALIGNING',
    'MAST_EXTENDING',
    'SCANNING',
    'RETURNING',
  ];
  if (!pausable.includes(prev.state)) return prev;
  return {
    ...prev,
    state: 'PAUSED',
    pausedFromState: prev.state,
    eventHistory: appendEvent(prev.eventHistory, 'PAUSED', `Mission paused from ${prev.state}.`, nowIso),
  };
}

export function resumeAmrMission(prev: AmrRuntimeState, nowIso = new Date().toISOString()): AmrRuntimeState {
  if (prev.state !== 'PAUSED' || !prev.pausedFromState) return prev;
  const resumed = prev.pausedFromState;
  return {
    ...prev,
    state: resumed,
    pausedFromState: null,
    eventHistory: appendEvent(prev.eventHistory, resumed, `Mission resumed in ${resumed}.`, nowIso),
  };
}

export function cancelAmrMission(prev: AmrRuntimeState, nowIso = new Date().toISOString()): AmrRuntimeState {
  if (prev.state === 'IDLE' || prev.state === 'COMPLETED') return prev;
  return {
    ...prev,
    state: 'CANCELLED',
    pausedFromState: null,
    eventHistory: appendEvent(
      prev.eventHistory,
      'CANCELLED',
      `Mission ${prev.missionCode ?? ''} cancelled by operator.`,
      nowIso,
    ),
  };
}

export function commandReturnToDock(
  prev: AmrRuntimeState,
  returnWaypoints: RobotWaypoint[],
  nowIso = new Date().toISOString(),
): AmrRuntimeState {
  if (returnWaypoints.length === 0) {
    return {
      ...prev,
      state: 'ERROR',
      errorMessage: 'No navigable route back to charging dock.',
      eventHistory: appendEvent(prev.eventHistory, 'ERROR', 'Return-to-dock route blocked.', nowIso),
    };
  }
  return {
    ...prev,
    state: 'RETURNING',
    pausedFromState: null,
    waypoints: returnWaypoints,
    currentWaypointIndex: Math.min(1, returnWaypoints.length - 1),
    targetMastHeightMeters: AMR_MIN_MAST_HEIGHT,
    eventHistory: appendEvent(
      prev.eventHistory,
      'RETURNING',
      `Retracting mast and returning to dock (${returnWaypoints.length} waypoints).`,
      nowIso,
    ),
  };
}

export function resetAmrToDock(prev: AmrRuntimeState, nowIso = new Date().toISOString()): AmrRuntimeState {
  const fresh = createInitialAmrState(prev.dockX, prev.dockZ, prev.robotId);
  return {
    ...fresh,
    eventHistory: [
      {
        timestamp: nowIso,
        state: 'IDLE',
        message: `${prev.robotId} reset to charging dock.`,
      },
    ],
  };
}

function normalizeAngleDiff(target: number, current: number): number {
  let diff = target - current;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  return diff;
}

/**
 * Deterministic time-step advancement of the AMR simulation state machine.
 * Never auto-submits an observation; stops cleanly in OBSERVATION_READY until operator acts.
 */
export function stepAmrSimulation(
  prev: AmrRuntimeState,
  dtSeconds: number,
  warehouseId: string,
  actorName: string,
  nowIso = new Date().toISOString(),
): AmrRuntimeState {
  const dt = Math.max(0, Math.min(0.25, dtSeconds));
  if (dt === 0) return prev;

  const activeStates: AmrState[] = [
    'NAVIGATING',
    'ALIGNING',
    'MAST_EXTENDING',
    'SCANNING',
    'RETURNING',
  ];
  if (!activeStates.includes(prev.state)) {
    return prev;
  }

  let next = {
    ...prev,
    elapsedSeconds: Number((prev.elapsedSeconds + dt).toFixed(2)),
  };

  if (next.state === 'NAVIGATING' || next.state === 'RETURNING') {
    // Ensure mast is stowed before returning
    if (next.state === 'RETURNING' && next.mastHeightMeters > AMR_MIN_MAST_HEIGHT + 0.02) {
      next.mastHeightMeters = Math.max(
        AMR_MIN_MAST_HEIGHT,
        Number((next.mastHeightMeters - AMR_MAST_SPEED_MPS * dt).toFixed(3)),
      );
      return next;
    }

    const wp = next.waypoints[next.currentWaypointIndex];
    if (!wp) {
      if (next.state === 'NAVIGATING') {
        next.state = 'ALIGNING';
        next.eventHistory = appendEvent(
          next.eventHistory,
          'ALIGNING',
          `Reached standoff position for ${next.targetBinCode}; aligning scanner face.`,
          nowIso,
        );
      } else {
        next.state = 'COMPLETED';
        next.eventHistory = appendEvent(
          next.eventHistory,
          'COMPLETED',
          `${next.robotId} docked cleanly after completing simulated mission.`,
          nowIso,
        );
      }
      return next;
    }

    const dx = wp.x - next.x;
    const dz = wp.z - next.z;
    const dist = Math.hypot(dx, dz);
    const step = AMR_CRUISE_SPEED_MPS * dt;

    if (dist <= step + 0.04) {
      next.x = wp.x;
      next.z = wp.z;
      next.traveledDistanceMeters = Number((next.traveledDistanceMeters + dist).toFixed(2));
      if (next.currentWaypointIndex < next.waypoints.length - 1) {
        next.currentWaypointIndex += 1;
      } else if (next.state === 'NAVIGATING') {
        next.state = 'ALIGNING';
        next.eventHistory = appendEvent(
          next.eventHistory,
          'ALIGNING',
          `Arrived at observation standoff for ${next.targetBinCode}; aligning chassis to rack.`,
          nowIso,
        );
      } else {
        next.state = 'COMPLETED';
        next.eventHistory = appendEvent(
          next.eventHistory,
          'COMPLETED',
          `${next.robotId} returned to dock. Simulated mission completed.`,
          nowIso,
        );
      }
    } else {
      const targetHeading = Math.atan2(dx, dz);
      const angleDiff = normalizeAngleDiff(targetHeading, next.headingRad);
      next.headingRad += angleDiff * Math.min(1, dt * 8);
      next.x = Number((next.x + (dx / dist) * step).toFixed(3));
      next.z = Number((next.z + (dz / dist) * step).toFixed(3));
      next.traveledDistanceMeters = Number((next.traveledDistanceMeters + step).toFixed(2));
    }
    return next;
  }

  if (next.state === 'ALIGNING') {
    if (!next.targetBinPos) {
      next.state = 'ERROR';
      next.errorMessage = 'Target bin coordinates unavailable during alignment.';
      return next;
    }
    const desiredHeading = Math.atan2(next.targetBinPos.x - next.x, next.targetBinPos.z - next.z);
    const diff = normalizeAngleDiff(desiredHeading, next.headingRad);
    if (Math.abs(diff) < 0.06) {
      next.headingRad = desiredHeading;
      next.state = 'MAST_EXTENDING';
      next.eventHistory = appendEvent(
        next.eventHistory,
        'MAST_EXTENDING',
        `Chassis aligned; extending telescopic mast to ${next.targetMastHeightMeters.toFixed(2)}m.`,
        nowIso,
      );
    } else {
      next.headingRad += Math.sign(diff) * Math.min(Math.abs(diff), dt * 3.4);
    }
    return next;
  }

  if (next.state === 'MAST_EXTENDING') {
    const heightDiff = next.targetMastHeightMeters - next.mastHeightMeters;
    const stepH = AMR_MAST_SPEED_MPS * dt;
    if (Math.abs(heightDiff) <= stepH + 0.02) {
      next.mastHeightMeters = Number(next.targetMastHeightMeters.toFixed(2));
      next.state = 'SCANNING';
      next.scanProgress = 0;
      next.eventHistory = appendEvent(
        next.eventHistory,
        'SCANNING',
        `Mast positioned at ${next.mastHeightMeters.toFixed(2)}m; capturing simulated optical scan of ${next.targetBinCode}.`,
        nowIso,
      );
    } else {
      next.mastHeightMeters = Number(
        (next.mastHeightMeters + Math.sign(heightDiff) * stepH).toFixed(3),
      );
    }
    return next;
  }

  if (next.state === 'SCANNING') {
    const progress = Math.min(1, next.scanProgress + dt / AMR_SCAN_DURATION_SEC);
    next.scanProgress = Number(progress.toFixed(2));
    if (progress >= 1) {
      const eventId = `sim-evt-${next.missionCode ?? 'amr'}-${next.targetBinCode ?? 'bin'}-${Math.floor(Date.parse(nowIso) / 1000)}`;
      next.state = 'OBSERVATION_READY';
      next.observation = {
        eventId,
        source: 'SIMULATED_AMR',
        deviceId: next.robotId,
        timestamp: nowIso,
        warehouseId,
        binId: next.targetBinId ?? '',
        binCode: next.targetBinCode ?? '',
        skuId: next.targetSkuId ?? '',
        skuCode: next.targetSkuCode ?? '',
        expectedQuantityAtScan: next.expectedQuantityAtTarget,
        observedQuantity: next.simulatedObservedQuantity,
        actor: actorName,
        handlingUnitCode: next.targetHandlingUnitCode,
        mastHeightMeters: next.mastHeightMeters,
        cameraLabelRead: `${next.targetBinCode ?? 'BIN'} | ${next.targetSkuCode ?? 'SKU'} | SIMULATED COUNT: ${next.simulatedObservedQuantity}`,
        submitted: false,
        submittedAuditId: null,
      };
      next.eventHistory = appendEvent(
        next.eventHistory,
        'OBSERVATION_READY',
        `Simulated observation ready for ${next.targetBinCode}: observed ${next.simulatedObservedQuantity} units of ${next.targetSkuCode} (expected ${next.expectedQuantityAtTarget}). Awaiting explicit operator submission.`,
        nowIso,
      );
    }
    return next;
  }

  return next;
}
