"""
Structured JSON exception classes and DRF handler matching Express { error: ... } format.
"""
from __future__ import annotations

from typing import Any

from rest_framework import status
from rest_framework.exceptions import APIException
from rest_framework.response import Response


class WaretraceApiError(APIException):
    """API exception carrying explicit HTTP status and optional extra JSON payload keys."""

    def __init__(self, detail: str, status_code: int = 400, extra: dict[str, Any] | None = None) -> None:
        super().__init__(detail=detail)
        self.status_code = status_code
        self.extra = extra or {}


def waretrace_exception_handler(exc: Exception, context: dict[str, Any]) -> Response:
    from rest_framework.views import exception_handler

    if isinstance(exc, WaretraceApiError):
        payload: dict[str, Any] = {"error": str(exc.detail), **exc.extra}
        return Response(payload, status=exc.status_code)

    response = exception_handler(exc, context)
    if response is not None:
        data = response.data
        if isinstance(data, dict):
            msg = data.get("detail") or data.get("error") or str(data)
        elif isinstance(data, list) and data:
            msg = str(data[0])
        else:
            msg = str(data)
        return Response({"error": str(msg)}, status=response.status_code)

    return Response(
        {"error": str(exc) or "Internal server error."},
        status=status.HTTP_500_INTERNAL_SERVER_ERROR,
    )
