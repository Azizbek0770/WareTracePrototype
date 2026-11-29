from django.urls import path

from warehouse.views import (
    AnalyticsView,
    DemoResetView,
    EventListView,
    InspectionSubmitView,
    NotificationAckView,
    ReceivingLookupView,
    ReceivingRegisterView,
    TransferExecuteView,
    WarehouseBundleView,
    WarehouseListView,
)

urlpatterns = [
    path("events", EventListView.as_view(), name="event-list"),
    path("warehouses", WarehouseListView.as_view(), name="warehouse-list"),
    path("warehouses/<str:warehouse_id>/bundle", WarehouseBundleView.as_view(), name="warehouse-bundle"),
    path("warehouses/<str:warehouse_id>/receiving/lookup", ReceivingLookupView.as_view(), name="receiving-lookup"),
    path("warehouses/<str:warehouse_id>/receiving/register", ReceivingRegisterView.as_view(), name="receiving-register"),
    path("warehouses/<str:warehouse_id>/inspections", InspectionSubmitView.as_view(), name="inspection-submit"),
    path("warehouses/<str:warehouse_id>/transfers", TransferExecuteView.as_view(), name="transfer-execute"),
    path("analytics/<str:warehouse_id>", AnalyticsView.as_view(), name="warehouse-analytics"),
    path("notifications/<str:notification_id>/acknowledge", NotificationAckView.as_view(), name="notification-ack"),
    path("demo/reset", DemoResetView.as_view(), name="demo-reset"),
]
