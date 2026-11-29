"""
2D occupancy grid builder and corner-safe 8-connected A* pathfinding
(exact parity with src/domain/pathfinding.ts).
"""
from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True)
class OccupancyGrid:
    cols: int
    rows: int
    cell_size: float
    origin_x: float
    origin_z: float
    blocked: bytearray


def build_occupancy_grid(
    width_meters: float,
    depth_meters: float,
    racks: list[dict[str, Any]],
    cell_size: float = 1.0,
    safety_margin: float = 0.35,
) -> OccupancyGrid:
    cols = max(4, math.ceil(width_meters / cell_size))
    rows = max(4, math.ceil(depth_meters / cell_size))
    origin_x = -width_meters / 2.0
    origin_z = -depth_meters / 2.0
    blocked = bytearray(cols * rows)

    for gz in range(rows):
        wz = origin_z + (gz + 0.5) * cell_size
        for gx in range(cols):
            wx = origin_x + (gx + 0.5) * cell_size
            if (
                wx < origin_x + 0.5
                or wx > origin_x + width_meters - 0.5
                or wz < origin_z + 0.5
                or wz > origin_z + depth_meters - 0.5
            ):
                blocked[gz * cols + gx] = 1
                continue

            for rack in racks:
                half_w = float(rack["width"]) / 2.0 + safety_margin
                half_d = float(rack["depth"]) / 2.0 + safety_margin
                if (
                    float(rack["posX"]) - half_w <= wx <= float(rack["posX"]) + half_w
                    and float(rack["posZ"]) - half_d <= wz <= float(rack["posZ"]) + half_d
                ):
                    blocked[gz * cols + gx] = 1
                    break

    return OccupancyGrid(
        cols=cols,
        rows=rows,
        cell_size=cell_size,
        origin_x=origin_x,
        origin_z=origin_z,
        blocked=blocked,
    )


def world_to_grid(grid: OccupancyGrid, x: float, z: float) -> tuple[int, int]:
    gx = math.floor((x - grid.origin_x) / grid.cell_size)
    gz = math.floor((z - grid.origin_z) / grid.cell_size)
    return (
        max(0, min(grid.cols - 1, gx)),
        max(0, min(grid.rows - 1, gz)),
    )


def grid_to_world(grid: OccupancyGrid, gx: int, gz: int) -> tuple[float, float]:
    return (
        round(grid.origin_x + (gx + 0.5) * grid.cell_size, 2),
        round(grid.origin_z + (gz + 0.5) * grid.cell_size, 2),
    )


def _is_blocked(grid: OccupancyGrid, gx: int, gz: int) -> bool:
    if gx < 0 or gz < 0 or gx >= grid.cols or gz >= grid.rows:
        return True
    return grid.blocked[gz * grid.cols + gx] == 1


def find_astar_path(
    grid: OccupancyGrid,
    start_world: tuple[float, float],
    goal_world: tuple[float, float],
) -> dict[str, Any]:
    sx, sz = world_to_grid(grid, start_world[0], start_world[1])
    gx, gz = world_to_grid(grid, goal_world[0], goal_world[1])

    if _is_blocked(grid, sx, sz):
        return {
            "reachable": False,
            "waypoints": [],
            "totalDistanceMeters": 0.0,
            "expandedNodes": 0,
            "error": "Start position is inside a blocked obstacle cell.",
        }
    if _is_blocked(grid, gx, gz):
        return {
            "reachable": False,
            "waypoints": [],
            "totalDistanceMeters": 0.0,
            "expandedNodes": 0,
            "error": "Target observation position is obstructed or outside navigable aisles.",
        }

    total_cells = grid.cols * grid.rows
    start_idx = sz * grid.cols + sx
    goal_idx = gz * grid.cols + gx

    g_score = [math.inf] * total_cells
    f_score = [math.inf] * total_cells
    came_from = [-1] * total_cells
    closed = bytearray(total_cells)
    in_open = bytearray(total_cells)

    open_list = [start_idx]
    in_open[start_idx] = 1
    g_score[start_idx] = 0.0
    f_score[start_idx] = math.hypot(gx - sx, gz - sz)

    dirs = (
        (1, 0, 1.0),
        (-1, 0, 1.0),
        (0, 1, 1.0),
        (0, -1, 1.0),
        (1, 1, math.sqrt(2.0)),
        (1, -1, math.sqrt(2.0)),
        (-1, 1, math.sqrt(2.0)),
        (-1, -1, math.sqrt(2.0)),
    )

    expanded_nodes = 0
    while open_list:
        best_pos = 0
        current = open_list[0]
        best_f = f_score[current]
        for i in range(1, len(open_list)):
            idx = open_list[i]
            if f_score[idx] < best_f:
                best_f = f_score[idx]
                current = idx
                best_pos = i

        if current == goal_idx:
            raw_cells: list[tuple[int, int]] = []
            trace = current
            while trace != -1:
                raw_cells.append((trace % grid.cols, trace // grid.cols))
                trace = came_from[trace]
            raw_cells.reverse()

            compressed: list[tuple[int, int]] = []
            for i, cell in enumerate(raw_cells):
                if i == 0 or i == len(raw_cells) - 1:
                    compressed.append(cell)
                else:
                    prev_c = raw_cells[i - 1]
                    next_c = raw_cells[i + 1]
                    dx1, dz1 = cell[0] - prev_c[0], cell[1] - prev_c[1]
                    dx2, dz2 = next_c[0] - cell[0], next_c[1] - cell[1]
                    if dx1 != dx2 or dz1 != dz2:
                        compressed.append(cell)

            waypoints: list[dict[str, Any]] = []
            for idx, (cx_g, cz_g) in enumerate(compressed):
                if idx == 0:
                    waypoints.append(
                        {"x": round(start_world[0], 2), "z": round(start_world[1], 2), "gridX": cx_g, "gridZ": cz_g}
                    )
                elif idx == len(compressed) - 1:
                    waypoints.append(
                        {"x": round(goal_world[0], 2), "z": round(goal_world[1], 2), "gridX": cx_g, "gridZ": cz_g}
                    )
                else:
                    wx, wz = grid_to_world(grid, cx_g, cz_g)
                    waypoints.append({"x": wx, "z": wz, "gridX": cx_g, "gridZ": cz_g})

            total_distance = 0.0
            for i in range(1, len(waypoints)):
                total_distance += math.hypot(
                    waypoints[i]["x"] - waypoints[i - 1]["x"],
                    waypoints[i]["z"] - waypoints[i - 1]["z"],
                )

            return {
                "reachable": True,
                "waypoints": waypoints,
                "totalDistanceMeters": round(total_distance, 2),
                "expandedNodes": expanded_nodes,
            }

        open_list.pop(best_pos)
        in_open[current] = 0
        closed[current] = 1
        expanded_nodes += 1

        cx = current % grid.cols
        cz = current // grid.cols

        for dx, dz, step_cost in dirs:
            nx, nz = cx + dx, cz + dz
            if _is_blocked(grid, nx, nz):
                continue
            if dx != 0 and dz != 0:
                if _is_blocked(grid, cx + dx, cz) or _is_blocked(grid, cx, cz + dz):
                    continue
            n_idx = nz * grid.cols + nx
            if closed[n_idx]:
                continue
            tentative_g = g_score[current] + step_cost * grid.cell_size
            if tentative_g < g_score[n_idx]:
                came_from[n_idx] = current
                g_score[n_idx] = tentative_g
                f_score[n_idx] = tentative_g + math.hypot(gx - nx, gz - nz) * grid.cell_size
                if not in_open[n_idx]:
                    open_list.append(n_idx)
                    in_open[n_idx] = 1

    return {
        "reachable": False,
        "waypoints": [],
        "totalDistanceMeters": 0.0,
        "expandedNodes": expanded_nodes,
        "error": "No navigable route exists between current position and target bin.",
    }
