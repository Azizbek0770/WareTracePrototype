"""
Realtime WebSocket broadcast dispatcher (Django Channels ASGI + post-commit safety).
"""
from __future__ import annotations

import logging
import re
from typing import Any

from asgiref.sync import async_to_sync
from channels.layers import get_channel_layer
from django.db import connection, transaction

from core.utils import to_iso, utc_now

logger = logging.getLogger(__name__)


def sanitize_group_segment(value: str) -> str:
    return re.sub(r"[^a-zA-Z0-9_.-]", "_", value)[:80]


def warehouse_group_name(warehouse_id: str | None) -> str:
    if not warehouse_id:
        return "waretrace_global"
    return f"waretrace_wh_{sanitize_group_segment(warehouse_id)}"


def _dispatch_group_send(group_name: str, envelope: dict[str, Any]) -> None:
    channel_layer = get_channel_layer()
    if channel_layer is None:
        return
    try:
        async_to_sync(channel_layer.group_send)(
            group_name,
            {
                "type": "waretrace.broadcast",
                "payload": envelope,
            },
        )
    except Exception as exc:
        logger.debug("WebSocket broadcast skipped for %s: %s", group_name, exc)


def emit_warehouse_ws_event(
    warehouse_id: str | None,
    event_type: str,
    payload: dict[str, Any],
) -> None:
    """
    Queues a real-time WebSocket message to the warehouse channel and global stream.
    Uses transaction.on_commit when inside an atomic transaction so listeners never observe stale reads.
    """
    envelope: dict[str, Any] = {
        "type": event_type,
        "warehouseId": warehouse_id,
        "timestamp": to_iso(utc_now()),
        **payload,
    }

    def _send() -> None:
        _dispatch_group_send("waretrace_global", envelope)
        if warehouse_id:
            _dispatch_group_send(warehouse_group_name(warehouse_id), envelope)

    if connection.in_atomic_block:
        transaction.on_commit(_send)
    else:
        _send()


def notify_warehouse_change(
    warehouse_id: str | None,
    reason: str,
    entities: list[str],
    extra: dict[str, Any] | None = None,
) -> None:
    emit_warehouse_ws_event(
        warehouse_id,
        "warehouse.updated",
        {
            "reason": reason,
            "entities": entities,
            **(extra or {}),
        },
    )
