from __future__ import annotations

import json
import os
from typing import Any

import pytest
from channels.testing import WebsocketCommunicator
from django.test import Client

from config.asgi import application


def _json_req(
    client: Client,
    method: str,
    path: str,
    *,
    token: str | None = None,
    body: dict[str, Any] | None = None,
) -> tuple[int, dict[str, Any] | list[Any]]:
    headers: dict[str, str] = {}
    if token:
        headers["HTTP_AUTHORIZATION"] = f"Bearer {token}"
    data = json.dumps(body) if body is not None else None
    fn = getattr(client, method.lower())
    kwargs: dict[str, Any] = {**headers}
    if data is not None:
        kwargs["data"] = data
        kwargs["content_type"] = "application/json"
    elif method.upper() in {"POST", "PATCH", "PUT"}:
        kwargs["data"] = "{}"
        kwargs["content_type"] = "application/json"
    res = fn(f"/api/v1{path}", **kwargs)
    return res.status_code, res.json()


def _auth(client: Client, actor: str, role: str, passcode: str | None = None) -> tuple[int, dict[str, Any]]:
    payload: dict[str, Any] = {"actor": actor, "role": role}
    if passcode is not None:
        payload["passcode"] = passcode
    status_code, data = _json_req(client, "POST", "/auth/session", body=payload)
    assert isinstance(data, dict)
    return status_code, data


@pytest.mark.django_db
def test_migrations_and_seeded_warehouses() -> None:
    client = Client()
    status_code, status_data = _json_req(client, "GET", "/system/status")
    assert status_code == 200
    assert isinstance(status_data, dict)
    assert status_data["realtimeTransport"] == "DJANGO_CHANNELS_WS"
    assert any(m.startswith("warehouse.") for m in status_data["migrationsApplied"])
    assert any(m.startswith("audits.") for m in status_data["migrationsApplied"])

    wh_code, warehouses = _json_req(client, "GET", "/warehouses")
    assert wh_code == 200
    assert isinstance(warehouses, list)
    assert len(warehouses) == 2
    assert any(w["code"] == "RIX-DEMO" for w in warehouses)
    assert any(w["code"] == "HEL-HUB" for w in warehouses)


@pytest.mark.django_db
def test_signature_scenario_a01_reconciliation_sop_and_rbac() -> None:
    client = Client()
    _, sup = _auth(client, "Elena Rostova", "SUPERVISOR")
    _, op = _auth(client, "Marcus Chen", "OPERATOR")
    sup_tok = sup["token"]
    op_tok = op["token"]

    _, warehouses = _json_req(client, "GET", "/warehouses")
    rix = next(w for w in warehouses if w["code"] == "RIX-DEMO")
    _, bundle_before = _json_req(client, "GET", f"/warehouses/{rix['id']}/bundle")
    bin_a01 = next(b for b in bundle_before["bins"] if b["code"] == "A-01")
    sku_001 = next(s for s in bundle_before["skus"] if s["code"] == "SKU-001")
    inv_before = next(i for i in bundle_before["inventory"] if i["binCode"] == "A-01" and i["skuCode"] == "SKU-001")
    assert inv_before["expectedQuantity"] == 8

    # 1. Create SIMULATED audit
    st, audit_res = _json_req(
        client,
        "POST",
        "/audits",
        token=sup_tok,
        body={
            "warehouseId": rix["id"],
            "mode": "SIMULATED",
            "scopeBinIds": [bin_a01["id"]],
            "notes": "Signature A-01 AMR verification",
        },
    )
    assert st == 201
    assert audit_res["mode"] == "SIMULATED"

    # 2. Plan A* mission
    st, mission_res = _json_req(
        client,
        "POST",
        "/missions",
        token=sup_tok,
        body={
            "warehouseId": rix["id"],
            "auditId": audit_res["id"],
            "targetBinId": bin_a01["id"],
            "robotId": "AMR-T01",
        },
    )
    assert st == 201
    assert len(mission_res["waypoints"]) >= 2
    assert mission_res["travelDistanceMeters"] > 0

    # 3. Submit SIMULATED_AMR observation (qty 6)
    event_id = "evt-test-signature-a01-001"
    st, obs_res = _json_req(
        client,
        "POST",
        f"/audits/{audit_res['id']}/observations/events",
        token=op_tok,
        body={
            "source": "SIMULATED_AMR",
            "event_id": event_id,
            "device_id": "AMR-T01",
            "bin_id": bin_a01["id"],
            "sku_id": sku_001["id"],
            "observed_quantity": 6,
            "notes": "Simulated AMR scan at A-01",
        },
    )
    assert st == 201
    assert obs_res["expectedInventoryMutated"] is False
    assert obs_res["observedQuantity"] == 6

    # 4. Duplicate event_id -> 409
    st, _ = _json_req(
        client,
        "POST",
        f"/audits/{audit_res['id']}/observations/events",
        token=op_tok,
        body={
            "source": "SIMULATED_AMR",
            "event_id": event_id,
            "device_id": "AMR-T01",
            "bin_id": bin_a01["id"],
            "sku_id": sku_001["id"],
            "observed_quantity": 6,
        },
    )
    assert st == 409

    # 5. Idempotent deterministic reconciliation
    st, cmp1 = _json_req(client, "POST", f"/audits/{audit_res['id']}/compare", token=sup_tok)
    assert st == 200
    assert cmp1["expectedInventoryMutated"] is False
    assert cmp1["shortageCount"] == 1
    missing = next(f for f in cmp1["findings"] if f["findingType"] == "MISSING")
    assert missing["discrepancy"] == -2
    assert missing["expectedQuantity"] == 8
    assert missing["observedQuantity"] == 6

    st, cmp2 = _json_req(client, "POST", f"/audits/{audit_res['id']}/compare", token=sup_tok)
    assert st == 200
    assert len(cmp2["findings"]) == len(cmp1["findings"])

    # 6. Expected stock unchanged
    _, bundle_after = _json_req(client, "GET", f"/warehouses/{rix['id']}/bundle")
    inv_after = next(i for i in bundle_after["inventory"] if i["binCode"] == "A-01" and i["skuCode"] == "SKU-001")
    assert inv_after["expectedQuantity"] == 8

    # 7. Grounded SOP explanation
    st, explain_res = _json_req(
        client,
        "POST",
        "/knowledge/explain-finding",
        token=sup_tok,
        body={"findingId": missing["id"], "warehouseId": rix["id"]},
    )
    assert st == 200
    assert explain_res["insufficientEvidence"] is False
    assert len(explain_res["citations"]) >= 1

    # 8. RBAC: OPERATOR cannot resolve finding (403)
    st, _ = _json_req(
        client,
        "POST",
        f"/findings/{missing['id']}/reviews",
        token=op_tok,
        body={"action": "MARK_RESOLVED", "notes": "Unauthorized operator attempt"},
    )
    assert st == 403

    # 9. SUPERVISOR review succeeds
    st, rev_res = _json_req(
        client,
        "POST",
        f"/findings/{missing['id']}/reviews",
        token=sup_tok,
        body={"action": "ACKNOWLEDGE", "notes": "Supervisor verified AMR evidence and scheduled recount."},
    )
    assert st == 201
    assert rev_res["newState"] == "IN_REVIEW"
    assert rev_res["expectedInventoryMutated"] is False


@pytest.mark.django_db
def test_quarantine_segregation_and_repackaging_validation() -> None:
    client = Client()
    _, op = _auth(client, "Marcus Chen", "OPERATOR")
    op_tok = op["token"]

    _, warehouses = _json_req(client, "GET", "/warehouses")
    rix = next(w for w in warehouses if w["code"] == "RIX-DEMO")
    _, bundle = _json_req(client, "GET", f"/warehouses/{rix['id']}/bundle")
    hu = next(h for h in bundle["handlingUnits"] if h["status"] == "IN_INSPECTION")

    st, fail_res = _json_req(
        client,
        "POST",
        f"/warehouses/{rix['id']}/inspections",
        token=op_tok,
        body={
            "handlingUnitId": hu["id"],
            "verdict": "FAIL",
            "checklist": {
                "packagingIntact": False,
                "labelLegible": True,
                "sealVerified": False,
                "quantityMatchesManifest": True,
            },
            "notes": "Crushed outer carton corner during inbound transit.",
        },
    )
    assert st == 201
    assert fail_res["verdict"] == "FAIL"
    assert fail_res["targetBinCode"] == "QRN-01"

    st, _ = _json_req(
        client,
        "POST",
        "/optimization/repackaging",
        token=op_tok,
        body={
            "warehouseId": rix["id"],
            "name": "Invalid Zero Dimension Test",
            "itemLengthCm": 0,
            "itemWidthCm": 10,
            "itemHeightCm": 10,
            "itemWeightKg": 2,
            "quantity": 5,
            "fragile": False,
            "maxCartonWeightKg": 25,
            "saveScenario": False,
        },
    )
    assert st == 400


@pytest.mark.django_db
def test_knowledge_ingestion_query_and_honest_refusal() -> None:
    client = Client()
    _, sup = _auth(client, "Elena Rostova", "SUPERVISOR")

    st, upload_res = _json_req(
        client,
        "POST",
        "/knowledge/documents",
        token=sup["token"],
        body={
            "title": "SOP-099 Cryogenic Battery Handling",
            "filename": "SOP-099-cryogenic.md",
            "category": "Safety SOP",
            "mimeType": "text/markdown",
            "content": "# Cryogenic Pack Handling\n\nAll lithium-thionyl packs require thermal glove inspection and storage below 15C in Zone Q.\n",
        },
    )
    assert st == 201
    assert upload_res["status"] == "INDEXED"
    assert upload_res["chunkCount"] >= 1

    st, grounded = _json_req(
        client,
        "POST",
        "/knowledge/query",
        body={"question": "What temperature and protective gear are required for lithium-thionyl packs?"},
    )
    assert st == 200
    assert grounded["insufficientEvidence"] is False
    assert len(grounded["citations"]) >= 1

    st, ungrounded = _json_req(
        client,
        "POST",
        "/knowledge/query",
        body={"question": "What is the orbital velocity of Neptune around the sun?"},
    )
    assert st == 200
    assert ungrounded["insufficientEvidence"] is True
    assert len(ungrounded["citations"]) == 0


@pytest.mark.django_db
def test_transfers_events_auth_guards_and_authorized_adjustment() -> None:
    client = Client()
    _, sup = _auth(client, "Elena Rostova", "SUPERVISOR")
    _, admin = _auth(client, "Soren Lindqvist", "ADMIN")
    assert admin["role"] == "ADMIN"

    _, warehouses = _json_req(client, "GET", "/warehouses")
    rix = next(w for w in warehouses if w["code"] == "RIX-DEMO")
    _, before = _json_req(client, "GET", f"/warehouses/{rix['id']}/bundle")

    bin_c02 = next(b for b in before["bins"] if b["code"] == "C-02")
    bin_e02 = next(b for b in before["bins"] if b["code"] == "E-02")
    sku_002 = next(s for s in before["skus"] if s["code"] == "SKU-002")
    c02_before = next(
        (i["expectedQuantity"] for i in before["inventory"] if i["binId"] == bin_c02["id"] and i["skuId"] == sku_002["id"]),
        0,
    )

    st, put_res = _json_req(
        client,
        "POST",
        f"/warehouses/{rix['id']}/transfers",
        token=sup["token"],
        body={
            "mode": "RECEIVE_AND_PUTAWAY",
            "skuId": sku_002["id"],
            "quantity": 5,
            "targetBinId": bin_c02["id"],
        },
    )
    assert st == 201
    assert put_res["targetBinCode"] == "C-02"
    assert put_res["targetAisle"] == "Aisle 2"

    st, rel_res = _json_req(
        client,
        "POST",
        f"/warehouses/{rix['id']}/transfers",
        token=sup["token"],
        body={
            "mode": "RELOCATE_HU",
            "handlingUnitId": put_res["handlingUnitId"],
            "targetBinId": bin_e02["id"],
        },
    )
    assert st == 200
    assert rel_res["sourceBinCode"] == "C-02"
    assert rel_res["targetBinCode"] == "E-02"
    assert rel_res["targetAisle"] == "Aisle 3"

    _, after = _json_req(client, "GET", f"/warehouses/{rix['id']}/bundle")
    c02_after = next(
        (i["expectedQuantity"] for i in after["inventory"] if i["binId"] == bin_c02["id"] and i["skuId"] == sku_002["id"]),
        0,
    )
    assert c02_after == c02_before
    assert any(e["category"] == "AMR_STATUS" and put_res["huCode"] in e["title"] for e in after["recentEvents"])

    # Tampered token rejected with 401
    st, _ = _json_req(
        client,
        "POST",
        "/audits",
        token=f"{sup['token']}tampered",
        body={"warehouseId": rix["id"], "mode": "SIMULATED"},
    )
    assert st == 401

    # Missing API route returns JSON 404
    res_404 = client.get("/api/v1/does-not-exist")
    assert res_404.status_code == 404
    assert "error" in res_404.json()

    # Health probe
    health = client.get("/api/health")
    assert health.status_code == 200
    assert health.json()["status"] == "ok"


@pytest.mark.django_db
def test_passcode_gate_and_live_authorized_adjustment() -> None:
    client = Client()
    prev_pass = os.environ.get("WARETRACE_SUPERVISOR_PASSCODE")
    try:
        os.environ["WARETRACE_SUPERVISOR_PASSCODE"] = "secret-99"
        st_denied, _ = _auth(client, "Elena Rostova", "SUPERVISOR")
        assert st_denied == 403

        st_ok, sup = _auth(client, "Elena Rostova", "SUPERVISOR", passcode="secret-99")
        assert st_ok == 201
        assert sup["authMode"] == "PASSCODE_VERIFIED"

        _, warehouses = _json_req(client, "GET", "/warehouses")
        rix = next(w for w in warehouses if w["code"] == "RIX-DEMO")
        _, bundle = _json_req(client, "GET", f"/warehouses/{rix['id']}/bundle")
        bin_a01 = next(b for b in bundle["bins"] if b["code"] == "A-01")
        sku_001 = next(s for s in bundle["skus"] if s["code"] == "SKU-001")

        # Create LIVE audit, observe 7, compare, and execute explicit authorized-adjustment
        _, aud = _json_req(
            client,
            "POST",
            "/audits",
            token=sup["token"],
            body={"warehouseId": rix["id"], "mode": "LIVE", "scopeBinIds": [bin_a01["id"]], "notes": "Live recount"},
        )
        _, _ = _json_req(
            client,
            "POST",
            f"/audits/{aud['id']}/observations/events",
            token=sup["token"],
            body={
                "source": "HANDHELD_SCANNER",
                "event_id": "evt-live-adj-1",
                "bin_id": bin_a01["id"],
                "sku_id": sku_001["id"],
                "observed_quantity": 7,
            },
        )
        _, cmp_res = _json_req(client, "POST", f"/audits/{aud['id']}/compare", token=sup["token"])
        fnd = next(f for f in cmp_res["findings"] if f["findingType"] == "MISSING")

        st_adj, adj_res = _json_req(
            client,
            "POST",
            f"/findings/{fnd['id']}/authorized-adjustment",
            token=sup["token"],
            body={"reason": "Physical recount confirmed 7 units by shift supervisor."},
        )
        assert st_adj == 200
        assert adj_res["previousQuantity"] == 8
        assert adj_res["newQuantity"] == 7
        assert adj_res["newRevision"] == 4
    finally:
        if prev_pass is None:
            os.environ.pop("WARETRACE_SUPERVISOR_PASSCODE", None)
        else:
            os.environ["WARETRACE_SUPERVISOR_PASSCODE"] = prev_pass


@pytest.mark.asyncio
@pytest.mark.django_db(transaction=True)
async def test_realtime_websocket_handshake_telemetry_and_live_broadcast() -> None:
    from asgiref.sync import sync_to_async

    # Unauthenticated WS connection must be rejected
    anon_comm = WebsocketCommunicator(application, "/ws/warehouses/wh-rix-demo-0001")
    anon_connected, _ = await anon_comm.connect()
    assert anon_connected is False

    # Tampered token WS connection must be rejected
    bad_comm = WebsocketCommunicator(application, "/ws/warehouses/wh-rix-demo-0001?token=wt1.invalid.sig")
    bad_connected, _ = await bad_comm.connect()
    assert bad_connected is False

    def _get_tokens() -> tuple[str, str]:
        c = Client()
        _, op = _auth(c, "Marcus Chen", "OPERATOR")
        _, sup = _auth(c, "Elena Rostova", "SUPERVISOR")
        return op["token"], sup["token"]

    op_tok, sup_tok = await sync_to_async(_get_tokens)()

    communicator = WebsocketCommunicator(
        application,
        f"/ws/warehouses/wh-rix-demo-0001?token={op_tok}",
    )
    connected, _ = await communicator.connect()
    assert connected is True

    hello = await communicator.receive_json_from()
    assert hello["type"] == "connection.established"
    assert hello["warehouseId"] == "wh-rix-demo-0001"
    assert hello["transport"] == "DJANGO_CHANNELS_WS"
    assert hello["actor"] == "Marcus Chen"
    assert hello["role"] == "OPERATOR"

    # Ping/pong
    await communicator.send_json_to({"type": "ping"})
    pong = await communicator.receive_json_from()
    assert pong["type"] == "pong"

    # Cross-warehouse telemetry on a scoped socket must be rejected
    await communicator.send_json_to(
        {
            "type": "amr.telemetry.publish",
            "warehouseId": "wh-hel-hub-0002",
            "data": {"robotId": "AMR-T01", "state": "NAVIGATING"},
        }
    )
    cross_err = await communicator.receive_json_from()
    assert cross_err["type"] == "error"

    # Live telemetry relay on authorized warehouse
    await communicator.send_json_to(
        {
            "type": "amr.telemetry.publish",
            "warehouseId": "wh-rix-demo-0001",
            "data": {"robotId": "AMR-T01", "state": "NAVIGATING", "x": -10.5, "z": 2.0},
        }
    )
    telem = await communicator.receive_json_from()
    assert telem["type"] == "amr.telemetry"
    assert telem["actor"] == "Marcus Chen"
    assert telem["data"]["robotId"] == "AMR-T01"

    # Triggering a backend REST write broadcasts real-time system.event + warehouse.updated to WS subscribers
    def _trigger_rest_write() -> None:
        c = Client()
        st, _ = _json_req(
            c,
            "POST",
            "/audits",
            token=sup_tok,
            body={"warehouseId": "wh-rix-demo-0001", "mode": "SIMULATED", "scopeBinIds": []},
        )
        assert st == 201

    await sync_to_async(_trigger_rest_write)()

    received_types = set()
    for _ in range(2):
        msg = await communicator.receive_json_from(timeout=3)
        received_types.add(msg["type"])

    assert "system.event" in received_types
    assert "warehouse.updated" in received_types

    await communicator.disconnect()


@pytest.mark.django_db
def test_django_admin_panel_and_root_separation(settings) -> None:
    from django.contrib.auth import get_user_model

    settings.WARETRACE_SERVE_SPA = False
    client = Client()

    root_res = client.get("/")
    assert root_res.status_code == 302
    assert root_res["Location"] == "/admin/"

    anon_admin = client.get("/admin/")
    assert anon_admin.status_code == 302
    assert anon_admin["Location"].startswith("/admin/login/")

    user_model = get_user_model()
    admin_user = user_model.objects.create_superuser(
        username="waretrace-admin",
        email="admin@waretrace.local",
        password="test-admin-pass-123",
    )
    client.force_login(admin_user)

    admin_home = client.get("/admin/")
    assert admin_home.status_code == 200
    body = admin_home.content.decode("utf-8")
    assert "WARETRACE Backend Control Panel" in body
    assert "Warehouses" in body
    assert "Audit sessions" in body

    css_res = client.get("/static/admin/css/base.css")
    assert css_res.status_code == 200


@pytest.mark.django_db
def test_security_rbac_and_non_demo_mode_guards(settings, monkeypatch) -> None:
    import time

    from core.auth import create_session

    client = Client()

    # Unauthenticated sensitive calls -> 401
    st_anon_reset, _ = _json_req(client, "POST", "/demo/reset")
    assert st_anon_reset == 401

    st_anon_adj, _ = _json_req(
        client,
        "POST",
        "/findings/fnd-nonexistent/authorized-adjustment",
        body={"reason": "Unauthorized adjustment attempt"},
    )
    assert st_anon_adj == 401

    # OPERATOR cannot reset demo fixtures or post authorized adjustments -> 403
    _, op = _auth(client, "Marcus Chen", "OPERATOR")
    st_op_reset, _ = _json_req(client, "POST", "/demo/reset", token=op["token"])
    assert st_op_reset == 403

    st_op_adj, _ = _json_req(
        client,
        "POST",
        "/findings/fnd-nonexistent/authorized-adjustment",
        token=op["token"],
        body={"reason": "Unauthorized operator adjustment"},
    )
    assert st_op_adj == 403

    # Expired token -> 401
    monkeypatch.setattr(settings, "WARETRACE_SESSION_TTL_SECONDS", 60)
    expired_session = create_session("Marcus Chen", "OPERATOR", "DEMO_SESSION")
    future_ts = int(time.time()) + 3600
    monkeypatch.setattr(time, "time", lambda: future_ts)
    st_exp, _ = _json_req(
        client,
        "POST",
        "/audits",
        token=expired_session.token,
        body={"warehouseId": "wh-rix-demo-0001", "mode": "SIMULATED"},
    )
    assert st_exp == 401
    monkeypatch.undo()

    # Outside explicit demo mode: arbitrary privilege elevation and demo reset are blocked
    settings.WARETRACE_DEMO_MODE = False
    st_elev_sup, _ = _auth(client, "Attacker", "SUPERVISOR")
    assert st_elev_sup == 403
    st_elev_adm, _ = _auth(client, "Attacker", "ADMIN")
    assert st_elev_adm == 403
    st_elev_op, _ = _auth(client, "Attacker", "OPERATOR")
    assert st_elev_op == 403

    # Previously issued DEMO_SESSION token is rejected once demo mode is off
    st_demo_tok, _ = _json_req(
        client,
        "POST",
        "/audits",
        token=op["token"],
        body={"warehouseId": "wh-rix-demo-0001", "mode": "SIMULATED"},
    )
    assert st_demo_tok == 401

    # Even a passcode-verified supervisor cannot wipe real data via /demo/reset when demo mode is off
    monkeypatch.setenv("WARETRACE_SUPERVISOR_PASSCODE", "prod-pass-77")
    st_pass, sup_pass = _auth(client, "Elena Rostova", "SUPERVISOR", passcode="prod-pass-77")
    assert st_pass == 201
    st_prod_reset, _ = _json_req(client, "POST", "/demo/reset", token=sup_pass["token"])
    assert st_prod_reset == 403
