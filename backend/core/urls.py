from django.urls import path

from core.views import AuthSessionView, SystemStatusView

urlpatterns = [
    path("auth/session", AuthSessionView.as_view(), name="auth-session"),
    path("system/status", SystemStatusView.as_view(), name="system-status"),
]
