from __future__ import annotations

import pytest

from warehouse.seed import reset_demo_database


@pytest.fixture(autouse=True)
def _clean_seeded_db(
    db: None,
    django_db_blocker,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Isolate test env secrets from local .env and reset deterministic seed fixtures."""
    monkeypatch.delenv("WARETRACE_SUPERVISOR_PASSCODE", raising=False)
    monkeypatch.delenv("WARETRACE_SESSION_SECRET", raising=False)
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    reset_demo_database()
