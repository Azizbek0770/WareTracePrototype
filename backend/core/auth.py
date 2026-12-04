"""
Stateless HMAC-SHA256 Bearer session tokens (wt1.*) + optional Supabase JWT support + RBAC permissions.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import secrets
import time
from dataclasses import dataclass
from typing import Iterable

import jwt
from django.conf import settings
from django.core.exceptions import ImproperlyConfigured
from rest_framework.authentication import BaseAuthentication
from rest_framework.exceptions import AuthenticationFailed
from rest_framework.permissions import BasePermission
from rest_framework.request import Request

from core.exceptions import WaretraceApiError
from core.utils import to_iso, utc_now

VALID_ROLES = {"OPERATOR", "SUPERVISOR", "ADMIN"}


@dataclass(frozen=True)
class ActiveSession:
    token: str
    actor: str
    role: str
    auth_mode: str  # 'DEMO_SESSION' | 'PASSCODE_VERIFIED' | 'SUPABASE_JWT'
    created_at: str


class AuthenticatedOperator:
    """Lightweight DRF user object representing the verified operator/supervisor session."""

    is_authenticated = True
    is_anonymous = False

    def __init__(self, session: ActiveSession) -> None:
        self.session = session
        self.username = session.actor
        self.role = session.role

    def __str__(self) -> str:
        return f"{self.session.actor} ({self.session.role})"


def _b64url_encode(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _b64url_decode(text: str) -> bytes:
    pad = "=" * (-len(text) % 4)
    return base64.urlsafe_b64decode(text + pad)


_EPHEMERAL_DEV_SECRET = secrets.token_urlsafe(48)


def is_demo_mode_enabled() -> bool:
    return bool(getattr(settings, "WARETRACE_DEMO_MODE", False))


def get_session_signing_secret() -> str:
    configured = (
        os.environ.get("WARETRACE_SESSION_SECRET", "").strip()
        or getattr(settings, "WARETRACE_SESSION_SECRET", "").strip()
    )
    if configured:
        return configured
    if getattr(settings, "DEBUG", False) or getattr(settings, "_running_pytest", False):
        return _EPHEMERAL_DEV_SECRET
    raise ImproperlyConfigured("WARETRACE_SESSION_SECRET must be set when DJANGO_DEBUG=false.")


def get_supervisor_passcode() -> str:
    return os.environ.get("WARETRACE_SUPERVISOR_PASSCODE", "").strip()


def sign_session_payload(payload_b64: str) -> str:
    digest = hmac.new(
        get_session_signing_secret().encode("utf-8"),
        payload_b64.encode("utf-8"),
        hashlib.sha256,
    ).digest()
    return _b64url_encode(digest)


def create_session(actor: str, role: str, auth_mode: str) -> ActiveSession:
    now_dt = utc_now()
    created_at = to_iso(now_dt) or ""
    ttl_seconds = max(60, int(getattr(settings, "WARETRACE_SESSION_TTL_SECONDS", 43200)))
    payload = {
        "actor": actor,
        "role": role,
        "authMode": auth_mode,
        "createdAt": created_at,
        "exp": int(time.time()) + ttl_seconds,
        "jti": secrets.token_hex(12),
    }
    payload_b64 = _b64url_encode(json.dumps(payload, separators=(",", ":")).encode("utf-8"))
    signature = sign_session_payload(payload_b64)
    token = f"wt1.{payload_b64}.{signature}"
    return ActiveSession(
        token=token,
        actor=actor,
        role=role,
        auth_mode=auth_mode,
        created_at=created_at,
    )


def _verify_wt1_token(token: str) -> ActiveSession | None:
    parts = token.split(".")
    if len(parts) != 3 or parts[0] != "wt1":
        return None
    _, payload_b64, provided_sig = parts
    if not payload_b64 or not provided_sig:
        return None

    expected_sig = sign_session_payload(payload_b64)
    if not hmac.compare_digest(provided_sig.encode("utf-8"), expected_sig.encode("utf-8")):
        return None

    try:
        parsed = json.loads(_b64url_decode(payload_b64).decode("utf-8"))
    except Exception:
        return None

    if not isinstance(parsed, dict):
        return None

    actor = parsed.get("actor")
    role = parsed.get("role")
    auth_mode = parsed.get("authMode")
    created_at = parsed.get("createdAt")
    exp = parsed.get("exp")

    if (
        not isinstance(actor, str)
        or not actor
        or role not in VALID_ROLES
        or auth_mode not in {"DEMO_SESSION", "PASSCODE_VERIFIED"}
        or not isinstance(created_at, str)
    ):
        return None

    if exp is not None and (not isinstance(exp, int) or exp < int(time.time())):
        return None

    demo_mode = is_demo_mode_enabled()
    if auth_mode == "DEMO_SESSION" and not demo_mode:
        return None

    configured_passcode = get_supervisor_passcode()
    if role in {"SUPERVISOR", "ADMIN"} and auth_mode != "PASSCODE_VERIFIED":
        if configured_passcode or not demo_mode:
            return None

    return ActiveSession(
        token=token,
        actor=actor,
        role=role,
        auth_mode=auth_mode,
        created_at=created_at,
    )


def _verify_supabase_jwt(token: str) -> ActiveSession | None:
    jwt_secret = os.environ.get("SUPABASE_JWT_SECRET", "").strip()
    if not jwt_secret:
        return None
    try:
        claims = jwt.decode(
            token,
            jwt_secret,
            algorithms=["HS256"],
            options={"verify_aud": False},
        )
    except Exception:
        return None

    user_meta = claims.get("user_metadata") or {}
    app_meta = claims.get("app_metadata") or {}
    raw_role = str(app_meta.get("waretrace_role") or user_meta.get("waretrace_role") or "OPERATOR").upper()
    role = raw_role if raw_role in VALID_ROLES else "OPERATOR"
    actor = str(
        user_meta.get("full_name")
        or user_meta.get("name")
        or claims.get("email")
        or claims.get("sub")
        or "Supabase Operator"
    )
    return ActiveSession(
        token=token,
        actor=actor,
        role=role,
        auth_mode="PASSCODE_VERIFIED" if role in {"SUPERVISOR", "ADMIN"} else "DEMO_SESSION",
        created_at=to_iso(utc_now()) or "",
    )


def verify_session_token(token: str) -> ActiveSession | None:
    if token.startswith("wt1."):
        return _verify_wt1_token(token)
    return _verify_supabase_jwt(token)


class WaretraceBearerAuthentication(BaseAuthentication):
    """Parses Bearer session tokens and causes DRF to emit HTTP 401 when auth is required."""

    def authenticate_header(self, request: Request) -> str:
        return "Bearer"

    def authenticate(self, request: Request) -> tuple[AuthenticatedOperator, ActiveSession] | None:
        header = request.META.get("HTTP_AUTHORIZATION", "")
        if not header.startswith("Bearer "):
            return None
        token = header[7:].strip()
        if not token:
            return None
        session = verify_session_token(token)
        if not session:
            raise AuthenticationFailed(
                "Invalid or expired operator session token. Acquire a token via POST /api/v1/auth/session."
            )
        return (AuthenticatedOperator(session), session)


class IsAuthenticatedOperator(BasePermission):
    """Requires a valid operator Bearer token (returns HTTP 401 when missing)."""

    message = (
        "Authentication required. Acquire an operator session token via "
        "POST /api/v1/auth/session before performing operational writes."
    )

    def has_permission(self, request: Request, view: object) -> bool:
        return bool(request.user and getattr(request.user, "is_authenticated", False))


def require_roles(roles: Iterable[str]) -> type[BasePermission]:
    allowed = tuple(roles)

    class RolePermission(BasePermission):
        def has_permission(self, request: Request, view: object) -> bool:
            user = request.user
            if not user or not getattr(user, "is_authenticated", False):
                return False
            session: ActiveSession = request.auth
            if session.role not in allowed:
                raise WaretraceApiError(
                    f"Authorization denied. Required role: {' or '.join(allowed)}; current role: {session.role}.",
                    status_code=403,
                )
            return True

    return RolePermission


def get_active_session(request: Request) -> ActiveSession | None:
    if request.user and getattr(request.user, "is_authenticated", False) and isinstance(request.auth, ActiveSession):
        return request.auth
    return None
