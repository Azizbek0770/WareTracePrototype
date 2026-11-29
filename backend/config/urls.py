"""
Root URL configuration for WARETRACE Django API + SPA fallback.
"""
from __future__ import annotations

from django.conf import settings
from django.contrib import admin
from django.http import FileResponse, HttpRequest, HttpResponse, HttpResponseRedirect, JsonResponse
from django.urls import include, path, re_path

admin.site.site_header = "WARETRACE Backend Control Panel"
admin.site.site_title = "WARETRACE Admin"
admin.site.index_title = "Warehouse Topology, Inventory, Audits, Robotics & Knowledge"


def health_probe(_request: HttpRequest) -> JsonResponse:
    return JsonResponse({"status": "ok", "service": "waretrace-django-realtime-server"})


def api_not_found(_request: HttpRequest, *_args: object, **_kwargs: object) -> JsonResponse:
    return JsonResponse({"error": "API endpoint not found."}, status=404)


def root_or_spa_fallback(request: HttpRequest) -> HttpResponse:
    if settings.WARETRACE_SERVE_SPA:
        index_file = settings.REPO_ROOT / "dist" / "index.html"
        if index_file.exists():
            return FileResponse(open(index_file, "rb"), content_type="text/html")
    if request.path == "/":
        return HttpResponseRedirect("/admin/")
    return HttpResponse(
        "WARETRACE Django Backend API & Admin Console. Visit /admin/ for Django Admin or run Vite on :3000 for the separate Frontend.",
        status=200,
        content_type="text/plain",
    )


urlpatterns = [
    path("admin/", admin.site.urls),
    path("admin", lambda _req: HttpResponseRedirect("/admin/")),
    path("api/health", health_probe),
    path("api/v1/", include("core.urls")),
    path("api/v1/", include("warehouse.urls")),
    path("api/v1/", include("audits.urls")),
    path("api/v1/", include("robotics.urls")),
    path("api/v1/", include("knowledge.urls")),
    path("api/v1/", include("optimization.urls")),
    re_path(r"^api(?:/.*)?$", api_not_found),
    re_path(r"^(?!api(?:/|$)|ws(?:/|$)|admin(?:/|$)|static(?:/|$)).*$", root_or_spa_fallback),
]
