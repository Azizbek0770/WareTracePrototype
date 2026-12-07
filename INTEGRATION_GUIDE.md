# WARETRACE Integration Guide — Reconciling with `RobotHack-WARETRACE-Prototype`

## 1. Standalone Reference Disclosure

During execution in this workspace, direct access to the external GitHub repository `https://github.com/Azizbek0770/RobotHack-WARETRACE-Prototype` (branches `main` @ `db4216b788568674094197837dd2aea1011195b8` and `focus/challenge07-audit-intelligence` @ `db7394ff005c2c16eb34896ce214d1e2b3201ad2`) was not available in the local environment.

Accordingly, this workspace implements a **complete, runnable standalone reference platform** honoring the canonical REST contracts, SQLite migration lineage, deterministic reconciliation semantics, and isolated RAG architecture required for direct reconciliation with the upstream repository.

## 2. Schema Alignment (`0006_audit_observation_sources`)

When merging into the upstream repository's existing migrations (`0001`–`0005`), preserve forward-only migration numbering and align `stock_observations` via `0006_audit_observation_sources`:

- `source TEXT NOT NULL CHECK(source IN ('MANUAL_COUNT','BARCODE_SCAN','CSV_IMPORT','SIMULATED_AMR','HARDWARE_ROBOT'))`
- `origin TEXT NOT NULL CHECK(origin IN ('LIVE','SIMULATED'))`
- `event_id TEXT NOT NULL UNIQUE` (prevents duplicate observation replay; API returns HTTP `409`)
- `device_id TEXT` (e.g., `AMR-T01` or handheld scanner serial)
- `handling_unit_code TEXT`
- `actor TEXT NOT NULL`

Additional operational modules introduced in this reference (`zones`, `racks`, `handling_units`, `inspection_records`, `inventory_transactions`, `robot_missions`, `notifications`, `optimization_scenarios`, `kb_documents`, `kb_chunks`, `kb_queries`) are cleanly isolated in migrations `0001`–`0007` and can be adopted incrementally without breaking existing audit tables.

## 3. Canonical Observation Event Endpoint

External robot bridges, mobile scanners, and the 3D simulator all target the identical ingestion endpoint:

```http
POST /api/v1/audits/{audit_id}/observations/events
Authorization: Bearer <session_token>
Content-Type: application/json

{
  "source": "SIMULATED_AMR",
  "event_id": "evt-amr-t01-a01-1732724000",
  "device_id": "AMR-T01",
  "timestamp": "2026-11-27T17:33:20.000Z",
  "bin_id": "bin-rix-a01-0001",
  "sku_id": "sku-001-0001",
  "observed_quantity": 6,
  "handling_unit_code": "HU-RIX-1001",
  "notes": "Simulated AMR telescopic mast scan at Bin A-01"
}
```

### Connecting a Real ROS 2 / AMR Bridge Later

1. Authenticate the robot gateway against `POST /api/v1/auth/session` (with `WARETRACE_SUPERVISOR_PASSCODE` / OIDC / Supabase JWT configured in `backend/core/auth.py`).
2. Publish scan payloads to `POST /api/v1/audits/{audit_id}/observations/events` with a supported `source` (`HANDHELD_SCANNER`, `MANUAL_COUNT`, `CSV_IMPORT`, or `SIMULATED_AMR`) and a deterministic idempotency key in `event_id`.
3. Never write directly to `expected_inventory`. Allow `POST /api/v1/audits/{audit_id}/compare` and supervisor review workflows to govern inventory discrepancies.

## 4. Environment Configuration

Copy `.env.example` to `.env` and configure:
- `SUPABASE_DB_URL` (or `DATABASE_URL`) — Primary Supabase PostgreSQL URI; when omitted, Django uses the local SQLite fallback at `WARETRACE_DB_PATH` (default `./data/waretrace_django.sqlite`).
- `GEMINI_API_KEY` — Enables server-side LLM synthesis in `backend/knowledge/rag_service.py` (if omitted, Knowledge Intelligence transparently operates in `OFFLINE_RETRIEVAL` mode with verbatim line citations).
- `WARETRACE_LLM_MODEL` — Optional model override (defaults to `gemini-4-hydrogen`).
- `WARETRACE_SUPERVISOR_PASSCODE` — Passcode gate for elevating sessions to `SUPERVISOR` or `ADMIN`.
- `DJANGO_SECRET_KEY` & `WARETRACE_SESSION_SECRET` — Required when `DJANGO_DEBUG="false"` (production mode).
- `WARETRACE_DEMO_MODE` — Explicit demo mode flag (defaults to `true` when `DJANGO_DEBUG="true"`; must be `false` in production).
