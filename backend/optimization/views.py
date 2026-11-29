"""
Optimization Laboratory REST API views.
"""
from __future__ import annotations

from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from core.auth import IsAuthenticatedOperator, get_active_session, require_roles
from core.exceptions import WaretraceApiError
from core.realtime import notify_warehouse_change
from core.utils import new_id, to_iso, utc_now
from optimization.heuristics import (
    evaluate_repackaging,
    evaluate_storage_optimization,
    prioritize_audit_targets,
)
from optimization.models import OptimizationScenario
from warehouse.services import load_warehouse_bundle


class RepackagingEvaluateView(APIView):
    permission_classes = [IsAuthenticatedOperator]

    def post(self, request: Request) -> Response:
        session = get_active_session(request)
        assert session is not None
        body = request.data if isinstance(request.data, dict) else {}

        warehouse_id = str(body.get("warehouseId") or "wh-rix-demo-0001")
        name = str(body.get("name") or "Repackaging Evaluation")
        try:
            item_l = float(body.get("itemLengthCm"))
            item_w = float(body.get("itemWidthCm"))
            item_h = float(body.get("itemHeightCm"))
            item_wt = float(body.get("itemWeightKg"))
            qty = float(body.get("quantity"))
            max_wt = float(body.get("maxCartonWeightKg", 25))
        except Exception:
            item_l = item_w = item_h = item_wt = qty = max_wt = 0.0

        fragile = bool(body.get("fragile", False))
        save_scenario = bool(body.get("saveScenario", False))

        evaluation = evaluate_repackaging(
            item_length_cm=item_l,
            item_width_cm=item_w,
            item_height_cm=item_h,
            item_weight_kg=item_wt,
            quantity=qty,
            fragile=fragile,
            max_carton_weight_kg=max_wt,
        )
        if not evaluation["valid"]:
            raise WaretraceApiError(
                str(evaluation.get("validationError") or "Invalid repackaging parameters."),
                status_code=400,
                extra={"evaluation": evaluation},
            )

        saved_id = None
        if save_scenario:
            saved_id = new_id("opt")
            OptimizationScenario.objects.create(
                id=saved_id,
                warehouse_id=warehouse_id,
                scenario_type="REPACKAGING",
                name=name,
                algorithm_note=evaluation["algorithmDisclaimer"],
                input_json={
                    "itemLengthCm": body.get("itemLengthCm"),
                    "itemWidthCm": body.get("itemWidthCm"),
                    "itemHeightCm": body.get("itemHeightCm"),
                    "itemWeightKg": body.get("itemWeightKg"),
                    "quantity": body.get("quantity"),
                    "fragile": fragile,
                    "maxCartonWeightKg": body.get("maxCartonWeightKg", 25),
                },
                result_json=evaluation,
                status="PROPOSED",
                created_by=session.actor,
                created_at=utc_now(),
            )
            notify_warehouse_change(warehouse_id, "optimization.scenario_saved", ["optimization"])

        return Response({"evaluation": evaluation, "savedScenarioId": saved_id})


class WarehouseOptimizationView(APIView):
    def get(self, _request: Request, warehouse_id: str) -> Response:
        bundle = load_warehouse_bundle(warehouse_id)
        if not bundle:
            raise WaretraceApiError("Warehouse not found.", status_code=404)

        wh = bundle["warehouse"]
        storage = evaluate_storage_optimization(
            bundle["bins"],
            bundle["inventory"],
            float(wh["dockX"]),
            float(wh["dockZ"]),
        )
        audit_priorities = prioritize_audit_targets(
            bundle["bins"],
            bundle["inventory"],
            bundle["skus"],
            bundle["findings"],
            float(wh["dockX"]),
            float(wh["dockZ"]),
        )
        saved_rows = OptimizationScenario.objects.filter(warehouse_id=wh["id"]).order_by("-created_at")[:20]
        saved_scenarios = [
            {
                "id": r.id,
                "warehouseId": wh["id"],
                "scenarioType": r.scenario_type,
                "name": r.name,
                "algorithmNote": r.algorithm_note,
                "inputJson": r.input_json,
                "resultJson": r.result_json,
                "status": r.status,
                "createdBy": r.created_by,
                "createdAt": to_iso(r.created_at),
            }
            for r in saved_rows
        ]
        return Response(
            {
                "storage": storage,
                "auditPriorities": audit_priorities,
                "savedScenarios": saved_scenarios,
            }
        )


class OptimizationScenarioCreateView(APIView):
    permission_classes = [IsAuthenticatedOperator]

    def post(self, request: Request) -> Response:
        session = get_active_session(request)
        assert session is not None
        body = request.data if isinstance(request.data, dict) else {}
        sc_id = new_id("opt")
        wh_id = str(body.get("warehouseId") or "")
        OptimizationScenario.objects.create(
            id=sc_id,
            warehouse_id=wh_id,
            scenario_type=str(body.get("scenarioType") or "STORAGE"),
            name=str(body.get("name") or "Optimization Proposal"),
            algorithm_note=str(body.get("algorithmNote") or "Heuristic proposal requiring supervisor approval"),
            input_json=body.get("inputJson") or {},
            result_json=body.get("resultJson") or {},
            status="PROPOSED",
            created_by=session.actor,
            created_at=utc_now(),
        )
        notify_warehouse_change(wh_id, "optimization.scenario_created", ["optimization"])
        return Response({"id": sc_id, "status": "PROPOSED"}, status=201)


class OptimizationScenarioDecisionView(APIView):
    permission_classes = [IsAuthenticatedOperator, require_roles(["SUPERVISOR", "ADMIN"])]

    def patch(self, request: Request, scenario_id: str) -> Response:
        body = request.data if isinstance(request.data, dict) else {}
        status_val = body.get("status")
        if status_val not in {"APPROVED", "REJECTED"}:
            raise WaretraceApiError("Status must be APPROVED or REJECTED.", status_code=400)

        sc = OptimizationScenario.objects.filter(id=scenario_id).first()
        if not sc:
            raise WaretraceApiError("Scenario not found.", status_code=404)

        sc.status = status_val
        sc.save(update_fields=["status"])
        notify_warehouse_change(sc.warehouse_id, "optimization.scenario_decided", ["optimization"])
        return Response({"ok": True, "status": status_val})
