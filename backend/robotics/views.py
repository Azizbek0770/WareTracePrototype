"""
Robot mission creation, A* path planning, telemetry updates, and Realtime WebSocket emission.
"""
from __future__ import annotations

import random

from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from core.auth import IsAuthenticatedOperator, get_active_session
from core.events import record_system_event
from core.exceptions import WaretraceApiError
from core.realtime import emit_warehouse_ws_event, notify_warehouse_change
from core.utils import new_id, to_iso, utc_now
from robotics.models import RobotMission
from robotics.pathfinding import build_occupancy_grid, find_astar_path
from warehouse.services import load_warehouse_bundle


class MissionCreateView(APIView):
    permission_classes = [IsAuthenticatedOperator]

    def post(self, request: Request) -> Response:
        session = get_active_session(request)
        assert session is not None
        body = request.data if isinstance(request.data, dict) else {}
        warehouse_id = str(body.get("warehouseId") or "")
        audit_id = body.get("auditId") or None
        target_bin_key = body.get("targetBinId")
        robot_id = str(body.get("robotId") or "AMR-T01")
        start_x = body.get("startX")
        start_z = body.get("startZ")

        bundle = load_warehouse_bundle(warehouse_id)
        if not bundle:
            raise WaretraceApiError(f'Warehouse "{warehouse_id}" not found.', status_code=404)

        target_bin = next(
            (b for b in bundle["bins"] if b["id"] == target_bin_key or b["code"] == target_bin_key),
            None,
        )
        if not target_bin:
            raise WaretraceApiError(
                f'Target bin "{target_bin_key}" not found in {bundle["warehouse"]["code"]}.',
                status_code=404,
            )

        wh = bundle["warehouse"]
        grid = build_occupancy_grid(wh["widthMeters"], wh["depthMeters"], bundle["racks"], 1.0, 0.35)
        origin_pos = (
            float(start_x) if isinstance(start_x, (int, float)) else float(wh["dockX"]),
            float(start_z) if isinstance(start_z, (int, float)) else float(wh["dockZ"]),
        )
        path_res = find_astar_path(grid, origin_pos, (float(target_bin["standoffX"]), float(target_bin["standoffZ"])))
        if not path_res["reachable"]:
            raise WaretraceApiError(
                str(path_res.get("error") or "No navigable aisle route found to target bin."),
                status_code=422,
            )

        now = utc_now()
        mission_id = new_id("msn")
        mission_code = f"MSN-SIM-{random.randint(100, 999)}"

        RobotMission.objects.create(
            id=mission_id,
            code=mission_code,
            warehouse_id=wh["id"],
            audit_id=audit_id,
            robot_id=robot_id,
            target_bin_id=target_bin["id"],
            state="MISSION_ASSIGNED",
            waypoints_json=path_res["waypoints"],
            travel_distance_meters=path_res["totalDistanceMeters"],
            elapsed_seconds=0.0,
            mast_height_meters=0.55,
            simulated_observation_json=None,
            created_by=session.actor,
            created_at=now,
            updated_at=now,
        )

        record_system_event(
            warehouse_id=wh["id"],
            category="AMR_STATUS",
            severity="INFO",
            title=f"{robot_id} Mission Assigned → {target_bin['code']} ({mission_code})",
            detail=(
                f"Planned {len(path_res['waypoints'])}-waypoint A* route "
                f"({path_res['totalDistanceMeters']:.1f}m) through {target_bin['aisle']}."
            ),
            actor=session.actor,
            actor_role=session.role,
            entity_ref=target_bin["code"],
            origin="SIMULATED",
            sap_object="EWM MFS Telegram",
        )
        emit_warehouse_ws_event(
            wh["id"],
            "mission.telemetry",
            {
                "missionId": mission_id,
                "code": mission_code,
                "robotId": robot_id,
                "state": "MISSION_ASSIGNED",
                "targetBinId": target_bin["id"],
                "targetBinCode": target_bin["code"],
                "waypoints": path_res["waypoints"],
                "travelDistanceMeters": path_res["totalDistanceMeters"],
            },
        )
        notify_warehouse_change(wh["id"], "mission.created", ["missions"])

        return Response(
            {
                "id": mission_id,
                "code": mission_code,
                "warehouseId": wh["id"],
                "auditId": audit_id,
                "robotId": robot_id,
                "targetBinId": target_bin["id"],
                "targetBinCode": target_bin["code"],
                "state": "MISSION_ASSIGNED",
                "waypoints": path_res["waypoints"],
                "travelDistanceMeters": path_res["totalDistanceMeters"],
                "expandedNodes": path_res["expandedNodes"],
                "createdAt": to_iso(now),
            },
            status=201,
        )


class MissionUpdateView(APIView):
    permission_classes = [IsAuthenticatedOperator]

    def patch(self, request: Request, mission_id: str) -> Response:
        session = get_active_session(request)
        assert session is not None
        mission = RobotMission.objects.select_related("target_bin").filter(id=mission_id).first()
        if not mission:
            raise WaretraceApiError("Robot mission not found.", status_code=404)

        body = request.data if isinstance(request.data, dict) else {}
        prev_state = mission.state

        if body.get("state") is not None:
            mission.state = str(body["state"])
        if isinstance(body.get("travelDistanceMeters"), (int, float)):
            mission.travel_distance_meters = float(body["travelDistanceMeters"])
        if isinstance(body.get("elapsedSeconds"), (int, float)):
            mission.elapsed_seconds = float(body["elapsedSeconds"])
        if isinstance(body.get("mastHeightMeters"), (int, float)):
            mission.mast_height_meters = float(body["mastHeightMeters"])
        if "simulatedObservation" in body:
            mission.simulated_observation_json = body.get("simulatedObservation")
        mission.updated_at = utc_now()
        mission.save()

        if body.get("state") and mission.state != prev_state:
            mast_note = (
                f" · Mast {mission.mast_height_meters:.2f}m"
                if isinstance(body.get("mastHeightMeters"), (int, float))
                else ""
            )
            record_system_event(
                warehouse_id=mission.warehouse_id,
                category="AMR_STATUS",
                severity="WARNING" if mission.state == "OBSERVATION_READY" else "INFO",
                title=f"{mission.robot_id} State → {mission.state} ({mission.target_bin.code})",
                detail=f"Mission {mission.code} transitioned {prev_state} → {mission.state}{mast_note}.",
                actor=mission.robot_id,
                actor_role=session.role,
                entity_ref=mission.target_bin.code,
                origin="SIMULATED",
                sap_object="EWM MFS Telegram",
            )

        emit_warehouse_ws_event(
            mission.warehouse_id,
            "mission.telemetry",
            {
                "missionId": mission.id,
                "code": mission.code,
                "robotId": mission.robot_id,
                "state": mission.state,
                "travelDistanceMeters": mission.travel_distance_meters,
                "elapsedSeconds": mission.elapsed_seconds,
                "mastHeightMeters": mission.mast_height_meters,
                "simulatedObservation": mission.simulated_observation_json,
            },
        )
        notify_warehouse_change(mission.warehouse_id, "mission.updated", ["missions"])
        return Response({"ok": True})
