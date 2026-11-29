from django.urls import path

from optimization.views import (
    OptimizationScenarioCreateView,
    OptimizationScenarioDecisionView,
    RepackagingEvaluateView,
    WarehouseOptimizationView,
)

urlpatterns = [
    path("optimization/repackaging", RepackagingEvaluateView.as_view(), name="opt-repackaging"),
    path("optimization/warehouse/<str:warehouse_id>", WarehouseOptimizationView.as_view(), name="opt-warehouse"),
    path("optimization/scenarios", OptimizationScenarioCreateView.as_view(), name="opt-scenario-create"),
    path("optimization/scenarios/<str:scenario_id>", OptimizationScenarioDecisionView.as_view(), name="opt-scenario-decision"),
]
