"""
Shared ID, timestamp, and lookup helpers for WARETRACE backend apps.
"""
from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import TYPE_CHECKING

from django.db.models import Q

if TYPE_CHECKING:
    from warehouse.models import Warehouse


def new_id(prefix: str) -> str:
    return f"{prefix}-{uuid.uuid4().hex[:8]}"


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def to_iso(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def parse_iso(raw: str | None) -> datetime | None:
    if not raw:
        return None
    text = raw.strip()
    if not text:
        return None
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    dt = datetime.fromisoformat(text)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt


def resolve_warehouse(warehouse_id_or_code: str) -> Warehouse | None:
    from warehouse.models import Warehouse

    key = (warehouse_id_or_code or "").strip()
    if not key:
        return None
    return Warehouse.objects.filter(Q(id=key) | Q(code=key)).first()
