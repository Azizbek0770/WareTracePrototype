from django.urls import path

from audits.views import (
    AuditCompareView,
    AuditCreateView,
    AuditDetailView,
    FindingAuthorizedAdjustmentView,
    FindingReviewCreateView,
    ObservationCsvImportView,
    ObservationEventCreateView,
)

urlpatterns = [
    path("audits", AuditCreateView.as_view(), name="audit-create"),
    path("audits/<str:audit_id>", AuditDetailView.as_view(), name="audit-detail"),
    path("audits/<str:audit_id>/observations/events", ObservationEventCreateView.as_view(), name="audit-obs-event"),
    path("audits/<str:audit_id>/observations/csv", ObservationCsvImportView.as_view(), name="audit-obs-csv"),
    path("audits/<str:audit_id>/compare", AuditCompareView.as_view(), name="audit-compare"),
    path("findings/<str:finding_id>/reviews", FindingReviewCreateView.as_view(), name="finding-review"),
    path(
        "findings/<str:finding_id>/authorized-adjustment",
        FindingAuthorizedAdjustmentView.as_view(),
        name="finding-authorized-adjustment",
    ),
]
