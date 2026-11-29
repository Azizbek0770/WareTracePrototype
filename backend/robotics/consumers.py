"""
Django Channels WebSocket consumers for real-time warehouse events, bundle sync, and AMR telemetry.
"""
from __future__ import annotations

from typing import Any

from channels.generic.websocket import AsyncJsonWebsocketConsumer

from core.realtime import warehouse_group_name
from core.utils import to_iso, utc_now


class WaretraceRealtimeConsumer(AsyncJsonWebsocketConsumer):
    """
    Multiplexed real-time WebSocket stream per warehouse or global stream:
    - ws/warehouses/<warehouse_id>
    - ws/events
    """

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        self.subscribed_groups: list[str] = []
        self.warehouse_id: str | None = None

    async def connect(self) -> None:
        route_kwargs = self.scope.get("url_route", {}).get("kwargs", {})
        raw_wh = route_kwargs.get("warehouse_id")
        self.warehouse_id = None if raw_wh in {None, "", "global"} else str(raw_wh)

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
                "timestamp": to_iso(utc_now()),
            }
        )

    async def disconnect(self, close_code: int) -> None:
        for grp in self.subscribed_groups:
            await self.channel_layer.group_discard(grp, self.channel_name)
        self.subscribed_groups = []

    async def receive_json(self, content: dict[str, Any], **kwargs: Any) -> None:
        msg_type = content.get("type")
        if msg_type == "ping":
            await self.send_json({"type": "pong", "timestamp": to_iso(utc_now())})
            return

        if msg_type == "subscribe.warehouse":
            next_wh = content.get("warehouseId")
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
            target_wh = content.get("warehouseId") or self.warehouse_id
            grp = warehouse_group_name(target_wh)
            await self.channel_layer.group_send(
                grp,
                {
                    "type": "waretrace.broadcast",
                    "payload": {
                        "type": msg_type.replace(".publish", ""),
                        "warehouseId": target_wh,
                        "timestamp": to_iso(utc_now()),
                        "data": content.get("data") or {},
                    },
                },
            )

    async def waretrace_broadcast(self, event: dict[str, Any]) -> None:
        await self.send_json(event["payload"])
