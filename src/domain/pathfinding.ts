import type { Rack, RobotWaypoint, Warehouse } from './types.js';

export interface OccupancyGrid {
  cols: number;
  rows: number;
  cellSize: number;
  originX: number;
  originZ: number;
  blocked: Uint8Array;
}

export interface PathResult {
  reachable: boolean;
  waypoints: RobotWaypoint[];
  totalDistanceMeters: number;
  expandedNodes: number;
  error?: string;
}

/**
 * Builds a 2D occupancy grid from live warehouse geometry.
 * Aisles and corridors are traversable (0); rack footprints with safety margin are blocked (1).
 */
export function buildOccupancyGrid(
  warehouse: Warehouse,
  racks: Rack[],
  cellSize = 1.0,
  safetyMargin = 0.35,
): OccupancyGrid {
  const cols = Math.max(4, Math.ceil(warehouse.widthMeters / cellSize));
  const rows = Math.max(4, Math.ceil(warehouse.depthMeters / cellSize));
  const originX = -warehouse.widthMeters / 2;
  const originZ = -warehouse.depthMeters / 2;
  const blocked = new Uint8Array(cols * rows);

  for (let gz = 0; gz < rows; gz++) {
    const wz = originZ + (gz + 0.5) * cellSize;
    for (let gx = 0; gx < cols; gx++) {
      const wx = originX + (gx + 0.5) * cellSize;
      // Keep 0.5m perimeter wall margin inside warehouse
      if (
        wx < originX + 0.5 ||
        wx > originX + warehouse.widthMeters - 0.5 ||
        wz < originZ + 0.5 ||
        wz > originZ + warehouse.depthMeters - 0.5
      ) {
        blocked[gz * cols + gx] = 1;
        continue;
      }

      for (const rack of racks) {
        const halfW = rack.width / 2 + safetyMargin;
        const halfD = rack.depth / 2 + safetyMargin;
        if (
          wx >= rack.posX - halfW &&
          wx <= rack.posX + halfW &&
          wz >= rack.posZ - halfD &&
          wz <= rack.posZ + halfD
        ) {
          blocked[gz * cols + gx] = 1;
          break;
        }
      }
    }
  }

  return { cols, rows, cellSize, originX, originZ, blocked };
}

export function worldToGrid(grid: OccupancyGrid, x: number, z: number): { gx: number; gz: number } {
  const gx = Math.floor((x - grid.originX) / grid.cellSize);
  const gz = Math.floor((z - grid.originZ) / grid.cellSize);
  return {
    gx: Math.max(0, Math.min(grid.cols - 1, gx)),
    gz: Math.max(0, Math.min(grid.rows - 1, gz)),
  };
}

export function gridToWorld(grid: OccupancyGrid, gx: number, gz: number): { x: number; z: number } {
  return {
    x: Number((grid.originX + (gx + 0.5) * grid.cellSize).toFixed(2)),
    z: Number((grid.originZ + (gz + 0.5) * grid.cellSize).toFixed(2)),
  };
}

function isBlocked(grid: OccupancyGrid, gx: number, gz: number): boolean {
  if (gx < 0 || gz < 0 || gx >= grid.cols || gz >= grid.rows) return true;
  return grid.blocked[gz * grid.cols + gx] === 1;
}

/**
 * Deterministic 4-connected + safe-corner 8-connected A* pathfinding on the occupancy grid.
 * Prevents diagonal corner-cutting through rack edges.
 */
export function findAStarPath(
  grid: OccupancyGrid,
  startWorld: { x: number; z: number },
  goalWorld: { x: number; z: number },
): PathResult {
  const start = worldToGrid(grid, startWorld.x, startWorld.z);
  const goal = worldToGrid(grid, goalWorld.x, goalWorld.z);

  if (isBlocked(grid, start.gx, start.gz)) {
    return {
      reachable: false,
      waypoints: [],
      totalDistanceMeters: 0,
      expandedNodes: 0,
      error: 'Start position is inside a blocked obstacle cell.',
    };
  }
  if (isBlocked(grid, goal.gx, goal.gz)) {
    return {
      reachable: false,
      waypoints: [],
      totalDistanceMeters: 0,
      expandedNodes: 0,
      error: 'Target observation position is obstructed or outside navigable aisles.',
    };
  }

  const totalCells = grid.cols * grid.rows;
  const startIdx = start.gz * grid.cols + start.gx;
  const goalIdx = goal.gz * grid.cols + goal.gx;

  const gScore = new Float64Array(totalCells).fill(Infinity);
  const fScore = new Float64Array(totalCells).fill(Infinity);
  const cameFrom = new Int32Array(totalCells).fill(-1);
  const closed = new Uint8Array(totalCells);
  const inOpen = new Uint8Array(totalCells);

  const openList: number[] = [startIdx];
  inOpen[startIdx] = 1;
  gScore[startIdx] = 0;
  fScore[startIdx] = Math.hypot(goal.gx - start.gx, goal.gz - start.gz);

  const dirs = [
    [1, 0, 1],
    [-1, 0, 1],
    [0, 1, 1],
    [0, -1, 1],
    [1, 1, Math.SQRT2],
    [1, -1, Math.SQRT2],
    [-1, 1, Math.SQRT2],
    [-1, -1, Math.SQRT2],
  ] as const;

  let expandedNodes = 0;

  while (openList.length > 0) {
    let bestPos = 0;
    let current = openList[0];
    let bestF = fScore[current];
    for (let i = 1; i < openList.length; i++) {
      const idx = openList[i];
      if (fScore[idx] < bestF) {
        bestF = fScore[idx];
        current = idx;
        bestPos = i;
      }
    }

    if (current === goalIdx) {
      const rawCells: Array<{ gx: number; gz: number }> = [];
      let trace = current;
      while (trace !== -1) {
        rawCells.push({ gx: trace % grid.cols, gz: Math.floor(trace / grid.cols) });
        trace = cameFrom[trace];
      }
      rawCells.reverse();

      // Compress collinear grid points for smooth industrial aisle travel
      const compressed: Array<{ gx: number; gz: number }> = [];
      for (let i = 0; i < rawCells.length; i++) {
        if (i === 0 || i === rawCells.length - 1) {
          compressed.push(rawCells[i]);
        } else {
          const prev = rawCells[i - 1];
          const curr = rawCells[i];
          const next = rawCells[i + 1];
          const dx1 = curr.gx - prev.gx;
          const dz1 = curr.gz - prev.gz;
          const dx2 = next.gx - curr.gx;
          const dz2 = next.gz - curr.gz;
          if (dx1 !== dx2 || dz1 !== dz2) {
            compressed.push(curr);
          }
        }
      }

      const waypoints: RobotWaypoint[] = compressed.map((c, idx) => {
        if (idx === 0) {
          return { x: Number(startWorld.x.toFixed(2)), z: Number(startWorld.z.toFixed(2)), gridX: c.gx, gridZ: c.gz };
        }
        if (idx === compressed.length - 1) {
          return { x: Number(goalWorld.x.toFixed(2)), z: Number(goalWorld.z.toFixed(2)), gridX: c.gx, gridZ: c.gz };
        }
        const world = gridToWorld(grid, c.gx, c.gz);
        return { x: world.x, z: world.z, gridX: c.gx, gridZ: c.gz };
      });

      let totalDistance = 0;
      for (let i = 1; i < waypoints.length; i++) {
        totalDistance += Math.hypot(
          waypoints[i].x - waypoints[i - 1].x,
          waypoints[i].z - waypoints[i - 1].z,
        );
      }

      return {
        reachable: true,
        waypoints,
        totalDistanceMeters: Number(totalDistance.toFixed(2)),
        expandedNodes,
      };
    }

    openList.splice(bestPos, 1);
    inOpen[current] = 0;
    closed[current] = 1;
    expandedNodes += 1;

    const cx = current % grid.cols;
    const cz = Math.floor(current / grid.cols);

    for (const [dx, dz, stepCost] of dirs) {
      const nx = cx + dx;
      const nz = cz + dz;
      if (isBlocked(grid, nx, nz)) continue;

      // Prevent cutting rack corners on diagonals
      if (dx !== 0 && dz !== 0) {
        if (isBlocked(grid, cx + dx, cz) || isBlocked(grid, cx, cz + dz)) {
          continue;
        }
      }

      const nIdx = nz * grid.cols + nx;
      if (closed[nIdx]) continue;

      const tentativeG = gScore[current] + stepCost * grid.cellSize;
      if (tentativeG < gScore[nIdx]) {
        cameFrom[nIdx] = current;
        gScore[nIdx] = tentativeG;
        fScore[nIdx] = tentativeG + Math.hypot(goal.gx - nx, goal.gz - nz) * grid.cellSize;
        if (!inOpen[nIdx]) {
          openList.push(nIdx);
          inOpen[nIdx] = 1;
        }
      }
    }
  }

  return {
    reachable: false,
    waypoints: [],
    totalDistanceMeters: 0,
    expandedNodes,
    error: 'No navigable route exists between current position and target bin.',
  };
}
