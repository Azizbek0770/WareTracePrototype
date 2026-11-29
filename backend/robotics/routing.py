from django.urls import re_path

from robotics.consumers import WaretraceRealtimeConsumer

websocket_urlpatterns = [
    re_path(r"^ws/warehouses/(?P<warehouse_id>[^/]+)/?$", WaretraceRealtimeConsumer.as_asgi()),
    re_path(r"^ws/events/?$", WaretraceRealtimeConsumer.as_asgi()),
]
