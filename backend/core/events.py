"""
System event ledger writer + real-time WebSocket emitter.
"""
from __future__ import annotations

import logging
from typing import Any

from core.realtime import emit_warehouse_ws_event
from core.utils import new_id, to_iso, utc_now

logger = logging.getLogger(__name__)


def serialize_system_event(ev: Any) -> dict[str, Any]:
    wh_code = getattr(ev, "_prefetched_wh_code", None)
    if wh_code is None and ev.warehouse_id:
        wh_code = ev.warehouse.code if ev.warehouse else None
    return {
        "id": ev.id,
        "warehouseId": ev.warehouse_id,
        "warehouseCode": wh_code,
        "category": ev.category,
        "severity": ev.severity,
        "title": ev.title,
        "detail": ev.detail,
        "actor": ev.actor,
        "actorRole": ev.actor_role,
        "entityRef": ev.entity_ref,
        "origin": ev.origin,
        "sapObject": ev.sap_object,
        "createdAt": to_iso(ev.created_at),
    }


def record_system_event(
    *,
    warehouse_id: str | None,
    category: str,
    title: str,
    detail: str,
    actor: str,
    actor_role: str,
    severity: str = "INFO",
    entity_ref: str | None = None,
    origin: str = "LIVE",
    sap_object: str | None = None,
) -> dict[str, Any] | None:
    from warehouse.models import SystemEvent

    try:
        ev = SystemEvent.objects.create(
            id=new_id("evt"),
            warehouse_id=warehouse_id,
            category=category,
            severity=severity,
            title=title,
            detail=detail,
            actor=actor,
            actor_role=actor_role,
            entity_ref=entity_ref,
            origin=origin,
            sap_object=sap_object,
            created_at=utc_now(),
        )
        serialized = serialize_system_event(ev)
        emit_warehouse_ws_event(warehouse_id, "system.event", {"event": serialized})
        return serialized
    except Exception as exc:
        logger.debug("Non-blocking system event logging failed: %s", exc)
        return None
