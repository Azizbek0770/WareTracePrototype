import type { Rack, RobotWaypoint, Warehouse, Zone } from './types.js';
import { buildOccupancyGrid, findAStarPath } from './pathfinding.js';

export type PutawayShuttlePhase =
  | 'IDLE'
  | 'CONVEYOR_INFEED'
  | 'LOADING'
  | 'FETCHING_SOURCE'
  | 'TRANSPORTING'
  | 'ALIGNING'
  | 'LIFTING'
  | 'PLACING'
  | 'LOWERING'
  | 'RETURNING';

export type PutawayJobMode = 'RECEIVE_ONLY' | 'PUTAWAY' | 'RELOCATE';

export interface ReceivingConveyorGeometry {
  hasReceivingZone: boolean;
  convCenterX: number;
  convCenterZ: number;
  convLength: number;
  convWidth: number;
  infeedX: number;
  dischargeX: number;
  beltTopY: number;
  pickupX: number;
  pickupZ: number;
  pickupHeadingRad: number;
}

export interface PutawayJobRequest {
  jobId: string;
  warehouseId: string;
  mode: PutawayJobMode;
  huCode: string;
  skuCode: string;
  quantity: number;
  targetBinId: string | null;
  targetBinCode: string | null;
  targetAisle: string | null;
  targetBinPos: { x: number; y: number; z: number } | null;
  targetStandoff: { x: number; z: number } | null;
  sourceBinCode?: string | null;
  sourceBinPos?: { x: number; y: number; z: number } | null;
  sourceStandoff?: { x: number; z: number } | null;
  reason?: string;
}

export interface PutawayShuttleEvent {
  timestamp: string;
  phase: PutawayShuttlePhase;
  message: string;
}

export interface PutawayShuttleState {
  robotId: string;
  phase: PutawayShuttlePhase;
  dockX: number;
  dockZ: number;
  dockHeadingRad: number;
  x: number;
  z: number;
  headingRad: number;
  liftHeightMeters: number;
  targetLiftHeightMeters: number;
  carryingCargo: boolean;
  placingOffset: number;
  conveyorBeltRunning: boolean;
  conveyorCartonVisible: boolean;
  conveyorCartonProgress: number;
  conveyorCartonLabel: string | null;
  stagedOnConveyorCount: number;
  activeJob: PutawayJobRequest | null;
  queue: PutawayJobRequest[];
  activeRouteWaypoints: RobotWaypoint[];
  fetchWaypoints: RobotWaypoint[];
  outboundWaypoints: RobotWaypoint[];
  returnWaypoints: RobotWaypoint[];
  currentWaypointIndex: number;
  phaseElapsedSec: number;
  completedJobsCount: number;
  lastCompletedSummary: string | null;
  eventHistory: PutawayShuttleEvent[];
}

export const SHUTTLE_TRAVEL_LIFT_HEIGHT = 0.42;
export const SHUTTLE_CONVEYOR_LOAD_HEIGHT = 0.78;
export const SHUTTLE_SPEED_MPS = 3.5;
export const SHUTTLE_LIFT_SPEED_MPS = 1.45;
export const CONVEYOR_SPEED_NORM_PER_SEC = 0.72;
export const LOADING_DURATION_SEC = 0.65;
export const PLACING_DURATION_SEC = 0.75;

/**
 * Computes exact, rack-free coordinates for the Receiving roller conveyor and AMR-S02's
 * pickup standby bay right at the conveyor discharge stop.
 */
export function computeReceivingConveyorGeometry(
  warehouse: Warehouse,
  zones: Zone[],
): ReceivingConveyorGeometry {
  const rcvZone = zones.find((z) => z.zoneType === 'RECEIVING');
  const zoneWidth = rcvZone ? rcvZone.maxX - rcvZone.minX : 8.0;
  const convLength = Number(Math.min(3.6, Math.max(2.6, zoneWidth * 0.36)).toFixed(2));
  const convWidth = 0.92;
  const convCenterX = Number(
    (rcvZone ? rcvZone.minX + convLength / 2 + 0.55 : warehouse.dockX + 1.5).toFixed(2),
  );
  const convCenterZ = Number((rcvZone ? rcvZone.minZ + 0.55 : warehouse.dockZ - 2.6).toFixed(2));
  const infeedX = Number((convCenterX - convLength / 2 + 0.25).toFixed(2));
  const dischargeX = Number((convCenterX + convLength / 2 - 0.25).toFixed(2));
  const pickupX = Number((convCenterX + convLength / 2 + 0.75).toFixed(2));
  const pickupZ = Number((convCenterZ - 0.1).toFixed(2));

  return {
    hasReceivingZone: Boolean(rcvZone),
    convCenterX,
    convCenterZ,
    convLength,
    convWidth,
    infeedX,
    dischargeX,
    beltTopY: 0.77,
    pickupX,
    pickupZ,
    // Facing -X directly toward the conveyor discharge stop
    pickupHeadingRad: -Math.PI / 2,
  };
}

function appendShuttleEvent(
  history: PutawayShuttleEvent[],
  phase: PutawayShuttlePhase,
  message: string,
): PutawayShuttleEvent[] {
  const next = [
    ...history,
    {
      timestamp: new Date().toISOString(),
      phase,
      message,
    },
  ];
  return next.slice(-24);
}

function normalizeAngle(rad: number): number {
  let a = rad;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

export function createInitialShuttleState(
  warehouse: Warehouse,
  zones: Zone[],
  stagedOnConveyorCount = 0,
): PutawayShuttleState {
  const geom = computeReceivingConveyorGeometry(warehouse, zones);
  const hasStaged = stagedOnConveyorCount > 0;
  return {
    robotId: 'AMR-S02',
    phase: 'IDLE',
    dockX: geom.pickupX,
    dockZ: geom.pickupZ,
    dockHeadingRad: geom.pickupHeadingRad,
    x: geom.pickupX,
    z: geom.pickupZ,
    headingRad: geom.pickupHeadingRad,
    liftHeightMeters: SHUTTLE_TRAVEL_LIFT_HEIGHT,
    targetLiftHeightMeters: SHUTTLE_TRAVEL_LIFT_HEIGHT,
    carryingCargo: false,
    placingOffset: 0,
    conveyorBeltRunning: false,
    conveyorCartonVisible: hasStaged,
    conveyorCartonProgress: hasStaged ? 1 : 0,
    conveyorCartonLabel: hasStaged ? `${stagedOnConveyorCount} staged` : null,
    stagedOnConveyorCount,
    activeJob: null,
    queue: [],
    activeRouteWaypoints: [],
    fetchWaypoints: [],
    outboundWaypoints: [],
    returnWaypoints: [],
    currentWaypointIndex: 0,
    phaseElapsedSec: 0,
    completedJobsCount: 0,
    lastCompletedSummary: null,
    eventHistory: [
      {
        timestamp: new Date().toISOString(),
        phase: 'IDLE',
        message: 'AMR-S02 parked empty at Receiving conveyor pickup bay. Awaiting HU receipt, inspection, or transfer.',
      },
    ],
  };
}

function planJobRoutes(
  startX: number,
  startZ: number,
  dockX: number,
  dockZ: number,
  job: PutawayJobRequest,
  warehouse: Warehouse,
  racks: Rack[],
): {
  fetchWaypoints: RobotWaypoint[];
  outboundWaypoints: RobotWaypoint[];
  returnWaypoints: RobotWaypoint[];
} {
  if (job.mode === 'RECEIVE_ONLY' || !job.targetStandoff) {
    return { fetchWaypoints: [], outboundWaypoints: [], returnWaypoints: [] };
  }

  const grid = buildOccupancyGrid(warehouse, racks, 1.0, 0.35);

  const fallbackSegment = (a: { x: number; z: number }, b: { x: number; z: number }): RobotWaypoint[] => [
    { x: a.x, z: a.z, gridX: Math.round(a.x), gridZ: Math.round(a.z) },
    { x: b.x, z: b.z, gridX: Math.round(b.x), gridZ: Math.round(b.z) },
  ];

  if (job.mode === 'RELOCATE' && job.sourceStandoff) {
    const fetchPath = findAStarPath(grid, { x: startX, z: startZ }, job.sourceStandoff);
    const outPath = findAStarPath(grid, job.sourceStandoff, job.targetStandoff);
    const retPath = findAStarPath(grid, job.targetStandoff, { x: dockX, z: dockZ });
    return {
      fetchWaypoints:
        fetchPath.waypoints.length >= 2 ? fetchPath.waypoints : fallbackSegment({ x: startX, z: startZ }, job.sourceStandoff),
      outboundWaypoints:
        outPath.waypoints.length >= 2 ? outPath.waypoints : fallbackSegment(job.sourceStandoff, job.targetStandoff),
      returnWaypoints:
        retPath.waypoints.length >= 2 ? retPath.waypoints : fallbackSegment(job.targetStandoff, { x: dockX, z: dockZ }),
    };
  }

  const outPath = findAStarPath(grid, { x: startX, z: startZ }, job.targetStandoff);
  const retPath = findAStarPath(grid, job.targetStandoff, { x: dockX, z: dockZ });
  return {
    fetchWaypoints: [],
    outboundWaypoints:
      outPath.waypoints.length >= 2 ? outPath.waypoints : fallbackSegment({ x: startX, z: startZ }, job.targetStandoff),
    returnWaypoints:
      retPath.waypoints.length >= 2 ? retPath.waypoints : fallbackSegment(job.targetStandoff, { x: dockX, z: dockZ }),
  };
}

function startJobFromState(
  prev: PutawayShuttleState,
  job: PutawayJobRequest,
  warehouse: Warehouse,
  racks: Rack[],
): PutawayShuttleState {
  const routes = planJobRoutes(prev.x, prev.z, prev.dockX, prev.dockZ, job, warehouse, racks);

  if (job.mode === 'RECEIVE_ONLY') {
    return {
      ...prev,
      phase: 'CONVEYOR_INFEED',
      activeJob: job,
      carryingCargo: false,
      placingOffset: 0,
      conveyorBeltRunning: true,
      conveyorCartonVisible: true,
      conveyorCartonProgress: 0,
      conveyorCartonLabel: `${job.huCode} · ${job.skuCode}`,
      activeRouteWaypoints: [],
      fetchWaypoints: [],
      outboundWaypoints: [],
      returnWaypoints: [],
      currentWaypointIndex: 0,
      phaseElapsedSec: 0,
      eventHistory: appendShuttleEvent(
        prev.eventHistory,
        'CONVEYOR_INFEED',
        `Conveyor moving ${job.huCode} (${job.skuCode} ×${job.quantity}) to Receiving inspection stop.`,
      ),
    };
  }

  if (job.mode === 'RELOCATE' && job.sourceStandoff) {
    return {
      ...prev,
      phase: 'FETCHING_SOURCE',
      activeJob: job,
      carryingCargo: false,
      placingOffset: 0,
      conveyorBeltRunning: false,
      activeRouteWaypoints: routes.fetchWaypoints,
      fetchWaypoints: routes.fetchWaypoints,
      outboundWaypoints: routes.outboundWaypoints,
      returnWaypoints: routes.returnWaypoints,
      currentWaypointIndex: routes.fetchWaypoints.length > 1 ? 1 : 0,
      phaseElapsedSec: 0,
      eventHistory: appendShuttleEvent(
        prev.eventHistory,
        'FETCHING_SOURCE',
        `AMR-S02 dispatched empty to ${job.sourceBinCode ?? 'source bin'} to retrieve ${job.huCode} → ${job.targetBinCode} (${job.targetAisle ?? ''}).`,
      ),
    };
  }

  // Standard PUTAWAY from Receiving conveyor into target aisle/bin
  return {
    ...prev,
    phase: 'CONVEYOR_INFEED',
    activeJob: job,
    carryingCargo: false,
    placingOffset: 0,
    conveyorBeltRunning: true,
    conveyorCartonVisible: true,
    conveyorCartonProgress: 0.08,
    conveyorCartonLabel: `${job.huCode} → ${job.targetBinCode ?? ''}`,
    activeRouteWaypoints: routes.outboundWaypoints,
    fetchWaypoints: [],
    outboundWaypoints: routes.outboundWaypoints,
    returnWaypoints: routes.returnWaypoints,
    currentWaypointIndex: routes.outboundWaypoints.length > 1 ? 1 : 0,
    phaseElapsedSec: 0,
    eventHistory: appendShuttleEvent(
      prev.eventHistory,
      'CONVEYOR_INFEED',
      `Conveyor feeding ${job.huCode} (${job.skuCode} ×${job.quantity}) to AMR-S02 for putaway into ${job.targetBinCode} (${job.targetAisle ?? 'Storage'}).`,
    ),
  };
}

export function enqueuePutawayJob(
  prev: PutawayShuttleState,
  job: PutawayJobRequest,
  warehouse: Warehouse,
  racks: Rack[],
): PutawayShuttleState {
  if (prev.phase === 'IDLE' && !prev.activeJob) {
    return startJobFromState(prev, job, warehouse, racks);
  }
  return {
    ...prev,
    queue: [...prev.queue, job],
    eventHistory: appendShuttleEvent(
      prev.eventHistory,
      prev.phase,
      `Queued ${job.mode} for ${job.huCode}${job.targetBinCode ? ` → ${job.targetBinCode}` : ''} (${prev.queue.length + 1} pending).`,
    ),
  };
}

export function syncStagedConveyorCount(
  prev: PutawayShuttleState,
  stagedCount: number,
): PutawayShuttleState {
  if (prev.phase !== 'IDLE') {
    return { ...prev, stagedOnConveyorCount: stagedCount };
  }
  const hasStaged = stagedCount > 0;
  return {
    ...prev,
    stagedOnConveyorCount: stagedCount,
    conveyorBeltRunning: false,
    conveyorCartonVisible: hasStaged,
    conveyorCartonProgress: hasStaged ? 1 : 0,
    conveyorCartonLabel: hasStaged ? `${stagedCount} staged` : null,
  };
}

function advanceAlongWaypoints(
  x: number,
  z: number,
  headingRad: number,
  waypoints: RobotWaypoint[],
  currentWaypointIndex: number,
  dtSeconds: number,
): { x: number; z: number; headingRad: number; currentWaypointIndex: number; arrived: boolean } {
  if (waypoints.length === 0 || currentWaypointIndex >= waypoints.length) {
    return { x, z, headingRad, currentWaypointIndex, arrived: true };
  }
  const target = waypoints[currentWaypointIndex];
  const dx = target.x - x;
  const dz = target.z - z;
  const dist = Math.hypot(dx, dz);
  const stepDist = SHUTTLE_SPEED_MPS * dtSeconds;
  const desiredHeading = dist > 0.001 ? Math.atan2(dx, dz) : headingRad;

  if (dist <= stepDist) {
    const nextIdx = currentWaypointIndex + 1;
    return {
      x: target.x,
      z: target.z,
      headingRad: desiredHeading,
      currentWaypointIndex: nextIdx,
      arrived: nextIdx >= waypoints.length,
    };
  }

  const ratio = stepDist / dist;
  return {
    x: x + dx * ratio,
    z: z + dz * ratio,
    headingRad: desiredHeading,
    currentWaypointIndex,
    arrived: false,
  };
}

function finishJobAndCheckQueue(
  prev: PutawayShuttleState,
  summary: string,
  warehouse: Warehouse,
  racks: Rack[],
  keepConveyorBoxStaged: boolean,
): PutawayShuttleState {
  const nextStaged = keepConveyorBoxStaged
    ? Math.max(1, prev.stagedOnConveyorCount)
    : prev.stagedOnConveyorCount;
  const idleBase: PutawayShuttleState = {
    ...prev,
    phase: 'IDLE',
    x: prev.dockX,
    z: prev.dockZ,
    headingRad: prev.dockHeadingRad,
    liftHeightMeters: SHUTTLE_TRAVEL_LIFT_HEIGHT,
    targetLiftHeightMeters: SHUTTLE_TRAVEL_LIFT_HEIGHT,
    carryingCargo: false,
    placingOffset: 0,
    conveyorBeltRunning: false,
    conveyorCartonVisible: nextStaged > 0,
    conveyorCartonProgress: nextStaged > 0 ? 1 : 0,
    conveyorCartonLabel: nextStaged > 0 ? `${nextStaged} staged` : null,
    stagedOnConveyorCount: nextStaged,
    activeJob: null,
    activeRouteWaypoints: [],
    fetchWaypoints: [],
    outboundWaypoints: [],
    returnWaypoints: [],
    currentWaypointIndex: 0,
    phaseElapsedSec: 0,
    completedJobsCount: prev.completedJobsCount + 1,
    lastCompletedSummary: summary,
    eventHistory: appendShuttleEvent(prev.eventHistory, 'IDLE', summary),
  };

  if (prev.queue.length > 0) {
    const [nextJob, ...rest] = prev.queue;
    return startJobFromState({ ...idleBase, queue: rest }, nextJob, warehouse, racks);
  }
  return idleBase;
}

export function stepShuttleSimulation(
  prev: PutawayShuttleState,
  dtSeconds: number,
  warehouse: Warehouse,
  racks: Rack[],
): PutawayShuttleState {
  if (prev.phase === 'IDLE' || !prev.activeJob) {
    return prev;
  }

  const dt = Math.min(0.25, Math.max(0.01, dtSeconds));
  const job = prev.activeJob;

  switch (prev.phase) {
    case 'CONVEYOR_INFEED': {
      const nextProg = Math.min(1, prev.conveyorCartonProgress + CONVEYOR_SPEED_NORM_PER_SEC * dt);
      if (nextProg < 1) {
        return {
          ...prev,
          conveyorBeltRunning: true,
          conveyorCartonVisible: true,
          conveyorCartonProgress: nextProg,
          phaseElapsedSec: prev.phaseElapsedSec + dt,
        };
      }

      // Reached end-of-conveyor stop sensor
      if (job.mode === 'RECEIVE_ONLY') {
        return finishJobAndCheckQueue(
          { ...prev, conveyorCartonProgress: 1 },
          `Received ${job.huCode} (${job.skuCode} ×${job.quantity}) — stopped at Receiving inspection sensor.`,
          warehouse,
          racks,
          true,
        );
      }

      return {
        ...prev,
        phase: 'LOADING',
        conveyorBeltRunning: false,
        conveyorCartonVisible: true,
        conveyorCartonProgress: 1,
        targetLiftHeightMeters: SHUTTLE_CONVEYOR_LOAD_HEIGHT,
        phaseElapsedSec: 0,
        eventHistory: appendShuttleEvent(
          prev.eventHistory,
          'LOADING',
          `AMR-S02 loading ${job.huCode} from conveyor discharge onto scissor-lift deck.`,
        ),
      };
    }

    case 'LOADING': {
      const nextElapsed = prev.phaseElapsedSec + dt;
      const t = Math.min(1, nextElapsed / LOADING_DURATION_SEC);
      // Raise slightly to belt height in first half, then settle onto travel deck once loaded
      const loaded = t >= 0.5;
      const liftH = loaded
        ? SHUTTLE_CONVEYOR_LOAD_HEIGHT - (t - 0.5) * 2 * (SHUTTLE_CONVEYOR_LOAD_HEIGHT - SHUTTLE_TRAVEL_LIFT_HEIGHT)
        : SHUTTLE_TRAVEL_LIFT_HEIGHT + t * 2 * (SHUTTLE_CONVEYOR_LOAD_HEIGHT - SHUTTLE_TRAVEL_LIFT_HEIGHT);

      if (t < 1) {
        return {
          ...prev,
          liftHeightMeters: liftH,
          carryingCargo: loaded,
          conveyorCartonVisible: !loaded,
          phaseElapsedSec: nextElapsed,
        };
      }

      return {
        ...prev,
        phase: 'TRANSPORTING',
        liftHeightMeters: SHUTTLE_TRAVEL_LIFT_HEIGHT,
        targetLiftHeightMeters: SHUTTLE_TRAVEL_LIFT_HEIGHT,
        carryingCargo: true,
        conveyorCartonVisible: prev.stagedOnConveyorCount > 1,
        conveyorCartonProgress: prev.stagedOnConveyorCount > 1 ? 1 : 0,
        activeRouteWaypoints: prev.outboundWaypoints,
        currentWaypointIndex: prev.outboundWaypoints.length > 1 ? 1 : 0,
        phaseElapsedSec: 0,
        eventHistory: appendShuttleEvent(
          prev.eventHistory,
          'TRANSPORTING',
          `AMR-S02 carrying ${job.huCode} along A* route into ${job.targetAisle ?? 'Storage'} → Bin ${job.targetBinCode}.`,
        ),
      };
    }

    case 'FETCHING_SOURCE': {
      const move = advanceAlongWaypoints(
        prev.x,
        prev.z,
        prev.headingRad,
        prev.fetchWaypoints,
        prev.currentWaypointIndex,
        dt,
      );
      if (!move.arrived) {
        return {
          ...prev,
          x: move.x,
          z: move.z,
          headingRad: move.headingRad,
          currentWaypointIndex: move.currentWaypointIndex,
          phaseElapsedSec: prev.phaseElapsedSec + dt,
        };
      }
      return {
        ...prev,
        x: move.x,
        z: move.z,
        headingRad: move.headingRad,
        phase: 'TRANSPORTING',
        carryingCargo: true,
        activeRouteWaypoints: prev.outboundWaypoints,
        currentWaypointIndex: prev.outboundWaypoints.length > 1 ? 1 : 0,
        phaseElapsedSec: 0,
        eventHistory: appendShuttleEvent(
          prev.eventHistory,
          'TRANSPORTING',
          `AMR-S02 picked up ${job.huCode} from ${job.sourceBinCode ?? 'source'} — routing to ${job.targetBinCode} (${job.targetAisle ?? ''}).`,
        ),
      };
    }

    case 'TRANSPORTING': {
      const move = advanceAlongWaypoints(
        prev.x,
        prev.z,
        prev.headingRad,
        prev.outboundWaypoints,
        prev.currentWaypointIndex,
        dt,
      );
      if (!move.arrived) {
        return {
          ...prev,
          x: move.x,
          z: move.z,
          headingRad: move.headingRad,
          currentWaypointIndex: move.currentWaypointIndex,
          phaseElapsedSec: prev.phaseElapsedSec + dt,
        };
      }

      return {
        ...prev,
        x: move.x,
        z: move.z,
        headingRad: move.headingRad,
        phase: 'ALIGNING',
        phaseElapsedSec: 0,
        eventHistory: appendShuttleEvent(
          prev.eventHistory,
          'ALIGNING',
          `Arrived at ${job.targetAisle ?? 'aisle'} standoff for Bin ${job.targetBinCode}. Aligning forks to bay.`,
        ),
      };
    }

    case 'ALIGNING': {
      if (!job.targetBinPos) {
        return { ...prev, phase: 'RETURNING', carryingCargo: false };
      }
      const desired = Math.atan2(job.targetBinPos.x - prev.x, job.targetBinPos.z - prev.z);
      const diff = normalizeAngle(desired - prev.headingRad);
      const maxTurn = 4.2 * dt;
      if (Math.abs(diff) > maxTurn) {
        return {
          ...prev,
          headingRad: prev.headingRad + Math.sign(diff) * maxTurn,
          phaseElapsedSec: prev.phaseElapsedSec + dt,
        };
      }
      const targetLift = Math.max(SHUTTLE_TRAVEL_LIFT_HEIGHT, job.targetBinPos.y - 0.12);
      return {
        ...prev,
        headingRad: desired,
        phase: 'LIFTING',
        targetLiftHeightMeters: targetLift,
        phaseElapsedSec: 0,
        eventHistory: appendShuttleEvent(
          prev.eventHistory,
          'LIFTING',
          `Raising scissor-lift deck to ${targetLift.toFixed(2)}m for Bin ${job.targetBinCode}.`,
        ),
      };
    }

    case 'LIFTING': {
      const diff = prev.targetLiftHeightMeters - prev.liftHeightMeters;
      const step = SHUTTLE_LIFT_SPEED_MPS * dt;
      if (Math.abs(diff) > step) {
        return {
          ...prev,
          liftHeightMeters: prev.liftHeightMeters + Math.sign(diff) * step,
          phaseElapsedSec: prev.phaseElapsedSec + dt,
        };
      }
      return {
        ...prev,
        liftHeightMeters: prev.targetLiftHeightMeters,
        phase: 'PLACING',
        placingOffset: 0,
        phaseElapsedSec: 0,
        eventHistory: appendShuttleEvent(
          prev.eventHistory,
          'PLACING',
          `Placing ${job.huCode} (${job.skuCode} ×${job.quantity}) into Bin ${job.targetBinCode}.`,
        ),
      };
    }

    case 'PLACING': {
      const nextElapsed = prev.phaseElapsedSec + dt;
      const prog = Math.min(1, nextElapsed / PLACING_DURATION_SEC);
      if (prog < 1) {
        return {
          ...prev,
          placingOffset: prog,
          carryingCargo: true,
          phaseElapsedSec: nextElapsed,
        };
      }
      return {
        ...prev,
        phase: 'LOWERING',
        carryingCargo: false,
        placingOffset: 0,
        targetLiftHeightMeters: SHUTTLE_TRAVEL_LIFT_HEIGHT,
        phaseElapsedSec: 0,
        eventHistory: appendShuttleEvent(
          prev.eventHistory,
          'LOWERING',
          `Delivered ${job.huCode} into Bin ${job.targetBinCode}. Retracting empty lift deck.`,
        ),
      };
    }

    case 'LOWERING': {
      const diff = SHUTTLE_TRAVEL_LIFT_HEIGHT - prev.liftHeightMeters;
      const step = SHUTTLE_LIFT_SPEED_MPS * 1.25 * dt;
      if (Math.abs(diff) > step) {
        return {
          ...prev,
          liftHeightMeters: prev.liftHeightMeters + Math.sign(diff) * step,
          phaseElapsedSec: prev.phaseElapsedSec + dt,
        };
      }
      return {
        ...prev,
        liftHeightMeters: SHUTTLE_TRAVEL_LIFT_HEIGHT,
        phase: 'RETURNING',
        carryingCargo: false,
        activeRouteWaypoints: prev.returnWaypoints,
        currentWaypointIndex: prev.returnWaypoints.length > 1 ? 1 : 0,
        phaseElapsedSec: 0,
        eventHistory: appendShuttleEvent(
          prev.eventHistory,
          'RETURNING',
          `AMR-S02 returning empty to Receiving conveyor pickup bay.`,
        ),
      };
    }

    case 'RETURNING': {
      const move = advanceAlongWaypoints(
        prev.x,
        prev.z,
        prev.headingRad,
        prev.returnWaypoints,
        prev.currentWaypointIndex,
        dt,
      );
      if (!move.arrived) {
        return {
          ...prev,
          x: move.x,
          z: move.z,
          headingRad: move.headingRad,
          currentWaypointIndex: move.currentWaypointIndex,
          phaseElapsedSec: prev.phaseElapsedSec + dt,
        };
      }
      return finishJobAndCheckQueue(
        prev,
        `Putaway complete: ${job.huCode} (${job.skuCode} ×${job.quantity}) stored in ${job.targetBinCode} (${job.targetAisle ?? ''}). AMR-S02 parked empty at Receiving.`,
        warehouse,
        racks,
        false,
      );
    }

    default:
      return prev;
  }
}

export function completeActiveShuttleJobInstantly(
  prev: PutawayShuttleState,
  warehouse: Warehouse,
  racks: Rack[],
): PutawayShuttleState {
  if (prev.phase === 'IDLE' || !prev.activeJob) return prev;
  const startCompleted = prev.completedJobsCount;
  let cur = prev;
  for (let i = 0; i < 600 && cur.completedJobsCount === startCompleted && cur.phase !== 'IDLE'; i++) {
    cur = stepShuttleSimulation(cur, 0.2, warehouse, racks);
  }
  return cur;
}

export function resetShuttleToPickupDock(
  prev: PutawayShuttleState,
  stagedOnConveyorCount = 0,
): PutawayShuttleState {
  const hasStaged = stagedOnConveyorCount > 0;
  return {
    ...prev,
    phase: 'IDLE',
    x: prev.dockX,
    z: prev.dockZ,
    headingRad: prev.dockHeadingRad,
    liftHeightMeters: SHUTTLE_TRAVEL_LIFT_HEIGHT,
    targetLiftHeightMeters: SHUTTLE_TRAVEL_LIFT_HEIGHT,
    carryingCargo: false,
    placingOffset: 0,
    conveyorBeltRunning: false,
    conveyorCartonVisible: hasStaged,
    conveyorCartonProgress: hasStaged ? 1 : 0,
    conveyorCartonLabel: hasStaged ? `${stagedOnConveyorCount} staged` : null,
    stagedOnConveyorCount,
    activeJob: null,
    queue: [],
    activeRouteWaypoints: [],
    fetchWaypoints: [],
    outboundWaypoints: [],
    returnWaypoints: [],
    currentWaypointIndex: 0,
    phaseElapsedSec: 0,
    eventHistory: appendShuttleEvent(
      prev.eventHistory,
      'IDLE',
      'AMR-S02 reset to Receiving pickup bay (empty, standby).',
    ),
  };
}
