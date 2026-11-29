"""
Optional Supabase client & connection introspection helper.
"""
from __future__ import annotations

import os
from functools import lru_cache
from typing import Any

from django.db import connection


def get_supabase_config() -> dict[str, Any]:
    url = os.environ.get("SUPABASE_URL", "").strip()
    anon_key = os.environ.get("SUPABASE_ANON_KEY", "").strip()
    service_key = os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "").strip()
    db_url = (
        os.environ.get("SUPABASE_DB_URL", "").strip()
        or os.environ.get("DATABASE_URL", "").strip()
        or os.environ.get("SUPABASE_DB_HOST", "").strip()
    )
    return {
        "url": url,
        "has_url": bool(url),
        "has_anon_key": bool(anon_key),
        "has_service_key": bool(service_key),
        "has_db_url": bool(db_url),
        "sdk_configured": bool(url and (service_key or anon_key)),
    }


@lru_cache(maxsize=1)
def get_supabase_client() -> Any | None:
    cfg = get_supabase_config()
    if not cfg["sdk_configured"]:
        return None
    try:
        from supabase import create_client

        key = os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "").strip() or os.environ.get("SUPABASE_ANON_KEY", "").strip()
        return create_client(cfg["url"], key)
    except Exception:
        return None


def get_database_status_code() -> str:
    if connection.vendor == "postgresql":
        cfg = get_supabase_config()
        db_target = (
            os.environ.get("SUPABASE_DB_URL", "")
            or os.environ.get("DATABASE_URL", "")
            or os.environ.get("SUPABASE_DB_HOST", "")
        ).lower()
        if cfg["has_url"] or "supabase" in db_target:
            return "SUPABASE_POSTGRES_CONNECTED"
        return "POSTGRES_CONNECTED"
    return "LOCAL_SQLITE_FALLBACK"
