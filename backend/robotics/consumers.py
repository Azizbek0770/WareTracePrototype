"""
Django Channels WebSocket consumers for real-time warehouse events, bundle sync, and AMR telemetry.
"""
from __future__ import annotations

from typing import Any
from urllib.parse import parse_qs

from asgiref.sync import sync_to_async
from channels.generic.websocket import AsyncJsonWebsocketConsumer

from core.auth import VALID_ROLES, ActiveSession, verify_session_token
from core.realtime import warehouse_group_name
from core.utils import to_iso, utc_now
from warehouse.models import Warehouse


def _extract_ws_token(scope: dict[str, Any]) -> str | None:
    for header_name, header_val in scope.get("headers", ()):
        if header_name.lower() == b"authorization":
            decoded = header_val.decode("utf-8", errors="ignore").strip()
            if decoded.startswith("Bearer "):
                token = decoded[7:].strip()
                if token:
                    return token
    raw_qs = scope.get("query_string", b"")
    if raw_qs:
        params = parse_qs(raw_qs.decode("utf-8", errors="ignore"))
        token_vals = params.get("token") or []
        for candidate in token_vals:
            cleaned = candidate.strip()
            if cleaned:
                return cleaned
    return None


@sync_to_async
def _warehouse_exists(warehouse_id: str) -> bool:
    return Warehouse.objects.filter(id=warehouse_id).exists()


class WaretraceRealtimeConsumer(AsyncJsonWebsocketConsumer):
    """
    Authenticated, multiplexed real-time WebSocket stream per warehouse or global stream:
    - ws/warehouses/<warehouse_id>
    - ws/events
    """

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        self.subscribed_groups: list[str] = []
        self.warehouse_id: str | None = None
        self.session: ActiveSession | None = None

    async def connect(self) -> None:
        token = _extract_ws_token(self.scope)
        session = verify_session_token(token) if token else None
        if session is None:
            await self.close(code=4401)
            return

        route_kwargs = self.scope.get("url_route", {}).get("kwargs", {})
        raw_wh = route_kwargs.get("warehouse_id")
        self.warehouse_id = None if raw_wh in {None, "", "global"} else str(raw_wh)

        if self.warehouse_id and not await _warehouse_exists(self.warehouse_id):
            await self.close(code=4404)
            return

        self.session = session
        if self.warehouse_id:
            groups = [warehouse_group_name(self.warehouse_id)]
        else:
            groups = ["waretrace_global"]

        for grp in groups:
            await self.channel_layer.group_add(grp, self.channel_name)
        self.subscribed_groups = groups

        await self.accept()
        await self.send_json(
            {
                "type": "connection.established",
                "warehouseId": self.warehouse_id,
                "transport": "DJANGO_CHANNELS_WS",
                "actor": session.actor,
                "role": session.role,
                "timestamp": to_iso(utc_now()),
            }
        )

    async def disconnect(self, close_code: int) -> None:
        for grp in self.subscribed_groups:
            await self.channel_layer.group_discard(grp, self.channel_name)
        self.subscribed_groups = []
        self.session = None

    async def receive_json(self, content: dict[str, Any], **kwargs: Any) -> None:
        if self.session is None:
            await self.close(code=4401)
            return

        msg_type = content.get("type")
        if msg_type == "ping":
            await self.send_json({"type": "pong", "timestamp": to_iso(utc_now())})
            return

        if msg_type == "subscribe.warehouse":
            next_wh = content.get("warehouseId")
            if next_wh is not None:
                if not isinstance(next_wh, str) or not next_wh.strip():
                    await self.send_json({"type": "error", "error": "Invalid warehouseId for subscription."})
                    return
                next_wh = next_wh.strip()
                if not await _warehouse_exists(next_wh):
                    await self.send_json({"type": "error", "error": "Unknown warehouseId for subscription."})
                    return
            next_group = warehouse_group_name(next_wh if next_wh else None)
            if next_group not in self.subscribed_groups:
                for grp in self.subscribed_groups:
                    await self.channel_layer.group_discard(grp, self.channel_name)
                await self.channel_layer.group_add(next_group, self.channel_name)
                self.subscribed_groups = [next_group]
                self.warehouse_id = next_wh
            await self.send_json(
                {
                    "type": "subscription.updated",
                    "warehouseId": self.warehouse_id,
                    "timestamp": to_iso(utc_now()),
                }
            )
            return

        if msg_type in {"amr.telemetry.publish", "shuttle.telemetry.publish"}:
            if self.session.role not in VALID_ROLES:
                await self.send_json({"type": "error", "error": "Unauthorized telemetry publication."})
                return
            target_wh = content.get("warehouseId") or self.warehouse_id
            if not isinstance(target_wh, str) or not target_wh.strip():
                await self.send_json({"type": "error", "error": "Valid warehouseId is required for telemetry."})
                return
            target_wh = target_wh.strip()
            if self.warehouse_id and target_wh != self.warehouse_id:
                await self.send_json(
                    {"type": "error", "error": "Cross-warehouse telemetry publication is not authorized."}
                )
                return
            if not await _warehouse_exists(target_wh):
                await self.send_json({"type": "error", "error": "Unknown warehouseId for telemetry."})
                return
            raw_data = content.get("data")
            if raw_data is not None and not isinstance(raw_data, dict):
                await self.send_json({"type": "error", "error": "Telemetry payload must be a JSON object."})
                return

            grp = warehouse_group_name(target_wh)
            await self.channel_layer.group_send(
                grp,
                {
                    "type": "waretrace.broadcast",
                    "payload": {
                        "type": msg_type.replace(".publish", ""),
                        "warehouseId": target_wh,
                        "actor": self.session.actor,
                        "actorRole": self.session.role,
                        "timestamp": to_iso(utc_now()),
                        "data": raw_data or {},
                    },
                },
            )

    async def waretrace_broadcast(self, event: dict[str, Any]) -> None:
        await self.send_json(event["payload"])
