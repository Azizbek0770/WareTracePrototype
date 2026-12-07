"""
Core auth and system status API endpoints.
"""
from __future__ import annotations

import hmac
import os

from django.db.migrations.recorder import MigrationRecorder
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from core.auth import (
    VALID_ROLES,
    create_session,
    get_active_session,
    get_supervisor_passcode,
    is_demo_mode_enabled,
)
from core.events import record_system_event
from core.exceptions import WaretraceApiError
from core.supabase_client import get_database_status_code, get_supabase_config
from knowledge.rag_chunker import LOCAL_EMBEDDING_DIM, LOCAL_EMBEDDING_MODEL
from knowledge.rag_service import get_rag_provider_state


class AuthSessionView(APIView):
    def post(self, request: Request) -> Response:
        body = request.data if isinstance(request.data, dict) else {}
        actor = str(body.get("actor") or "Elena Rostova").strip() or "Elena Rostova"
        raw_role = str(body.get("role") or "SUPERVISOR").strip().upper()
        target_role = raw_role if raw_role in VALID_ROLES else "OPERATOR"
        passcode = body.get("passcode")

        configured_passcode = get_supervisor_passcode()
        demo_mode = is_demo_mode_enabled()
        auth_mode = "DEMO_SESSION"
        if target_role in {"SUPERVISOR", "ADMIN"}:
            if configured_passcode:
                if not isinstance(passcode, str) or not hmac.compare_digest(passcode, configured_passcode):
                    raise WaretraceApiError(
                        "Supervisor passcode required when WARETRACE_SUPERVISOR_PASSCODE is configured.",
                        status_code=403,
                    )
                auth_mode = "PASSCODE_VERIFIED"
            elif not demo_mode:
                raise WaretraceApiError(
                    "Supervisor/Admin elevation is disabled outside explicit demo mode unless WARETRACE_SUPERVISOR_PASSCODE is verified.",
                    status_code=403,
                )
        elif not demo_mode:
            raise WaretraceApiError(
                "Demo session issuance is disabled outside explicit demo mode. Authenticate with a verified JWT.",
                status_code=403,
            )

        session = create_session(actor, target_role, auth_mode)
        record_system_event(
            warehouse_id=None,
            category="ROLE_SWITCH",
            severity="INFO",
            title=f"Session Role Switched → {session.role}",
            detail=f"{session.actor} authenticated with {session.role} privileges ({session.auth_mode}).",
            actor=session.actor,
            actor_role=session.role,
            entity_ref=session.role,
            origin="LIVE",
            sap_object="SU01 / Role Gate",
        )
        return Response(
            {
                "token": session.token,
                "actor": session.actor,
                "role": session.role,
                "authMode": session.auth_mode,
            },
            status=201,
        )


class SystemStatusView(APIView):
    def get(self, request: Request) -> Response:
        rag = get_rag_provider_state()
        session = get_active_session(request)
        supa = get_supabase_config()

        applied = list(
            MigrationRecorder.Migration.objects.filter(
                app__in=["warehouse", "audits", "robotics", "knowledge", "optimization"]
            )
            .order_by("app", "name")
            .values_list("app", "name")
        )
        migrations_applied = [f"{app}.{name}" for app, name in applied]

        return Response(
            {
                "database": get_database_status_code(),
                "databaseEngine": "postgresql" if supa["has_db_url"] else "sqlite3",
                "supabaseConfigured": supa["has_db_url"] or supa["sdk_configured"],
                "realtimeTransport": "DJANGO_CHANNELS_WS",
                "demoMode": is_demo_mode_enabled(),
                "migrationsApplied": migrations_applied,
                "ragProvider": "GEMINI_CONFIGURED" if rag["configured"] else "OFFLINE_RETRIEVAL_ONLY",
                "llmModel": rag["model"],
                "embeddingModel": LOCAL_EMBEDDING_MODEL,
                "embeddingDim": LOCAL_EMBEDDING_DIM,
                "sourceRepositoryStatus": "DJANGO_SUPABASE_REALTIME_IMPLEMENTATION",
                "activeOperator": (
                    {
                        "actor": session.actor,
                        "role": session.role,
                        "authenticated": True,
                        "authMode": session.auth_mode,
                    }
                    if session
                    else {
                        "actor": "Unauthenticated Viewer",
                        "role": "OPERATOR",
                        "authenticated": False,
                        "authMode": "DEMO_SESSION",
                    }
                ),
            }
        )
