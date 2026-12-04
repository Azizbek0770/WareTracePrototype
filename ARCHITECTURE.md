# WARETRACE Platform Architecture

## 1. Core Design Principle

**An observation is not an inventory correction.**

WARETRACE enforces strict separation between:
1. **Expected Inventory Baseline** (`expected_inventory` + append-only `inventory_transactions`),
2. **Immutable Audit Snapshots** (`audit_snapshots`, capturing `expected_quantity` and `inventory_revision` at audit start),
3. **Immutable Stock Observations** (`stock_observations`, tagged with `source` and `origin = LIVE | SIMULATED`, deduplicated by `event_id`),
4. **Deterministic Reconciliation Findings** (`audit_findings`, pure comparison of snapshot vs. observation),
5. **Append-Only Supervisor Reviews** (`finding_reviews`, requiring RBAC role validation for closing/approving proposals), and
6. **Isolated Knowledge Retrieval & Explanation** (`kb_documents`, `kb_chunks`, `kb_queries`).

No simulated AMR scan, CSV import, manual count observation, or RAG response can ever mutate `expected_inventory.expected_quantity`.

## 2. System Topology

- **Frontend (`/src/`)**: React 19 + TypeScript + Tailwind CSS v4 + Three.js (`WarehouseTwin3D.tsx`) + Recharts + `WaretraceRealtimeClient` (`src/lib/realtimeClient.ts`) subscribing to Django Channels WebSockets for instant event streaming, notification delivery, and multi-client bundle synchronization.
- **Pure Domain Layer (`/src/domain/` & mirrored in `/backend/`)**:
  - `reconciliation.ts` / `audits/reconciliation.py` — Deterministic classification (`MISSING`, `EXCESS`, `MATCH`, `STALE_SNAPSHOT`, `UNREGISTERED_HU`, `MISPLACED_HU`, `INCORRECT_BIN_ASSOCIATION`, `INCOMPLETE_COVERAGE`) and finding state machine transitions.
  - `pathfinding.ts` / `robotics/pathfinding.py` — Occupancy grid builder from live rack coordinates and corner-safe 8-connected A* path planner.
  - `amrStateMachine.ts` & `putawayShuttleMachine.ts` — Explicit autonomous robot and conveyor/shuttle state machines. Never auto-submits observations.
  - `optimization.ts` / `optimization/heuristics.py` — Heuristic 3D carton/repackaging evaluator, storage congestion relocation proposer, and documented multi-criteria audit prioritizer.
  - `ragChunker.ts` / `knowledge/rag_chunker.py` — Heading-aware, line-number-preserving chunker, deterministic 128d FNV-1a feature-hashed embeddings (`waretrace-local-hash-bm25-v1`), and hybrid BM25 + cosine retrieval.
  - `analytics.ts` — Transparent labour-time cost model separating gross potential labour value from net monthly impact.
- **Backend (`/backend/` — Django 6 + DRF + Channels ASGI + Supabase PostgreSQL)**:
  - `config/` — Django settings (`SUPABASE_DB_URL` / `DATABASE_URL` via `dj_database_url` + `psycopg`), ASGI `ProtocolTypeRouter` (`http` + `websocket`), and SPA/API routing.
  - `core/` — Stateless HMAC `wt1.*` (with TTL expiration, ephemeral dev secret or required production `WARETRACE_SESSION_SECRET`) + optional Supabase JWT authentication, explicit `WARETRACE_DEMO_MODE` gating, RBAC permissions (`OPERATOR`, `SUPERVISOR`, `ADMIN`), post-commit `emit_warehouse_ws_event` Channels broadcaster, and `record_system_event`.
  - `warehouse/` — Relational topology/inventory models (`warehouses`..`system_events`), deterministic `seed_waretrace` management command, receiving/inspection/quarantine/transfer transactions, analytics, and demo-mode-gated reset.
  - `audits/` — Audit sessions, frozen snapshots, deduplicated observation ingestion, deterministic reconciliation API, append-only supervisor reviews, and explicit `authorized-adjustment` endpoint.
  - `robotics/` — A* mission planning API and authenticated `WaretraceRealtimeConsumer` (`ws/warehouses/<warehouse_id>`, `ws/events` with warehouse-scoped telemetry authorization).
  - `knowledge/` — Isolated SOP ingestion, SHA-256 deduplication, server-side Gemini synthesis (`google-genai`), and transparent `OFFLINE_RETRIEVAL` fallback.
  - `optimization/` — Heuristic repackaging, storage slotting, and supervisor approval endpoints.

## 3. Realtime WebSocket Flows

- Every operational write persists atomically to PostgreSQL/Supabase and emits `system.event`, `warehouse.updated`, `mission.telemetry`, `notification.created`, `knowledge.updated`, or `demo.reset` via `transaction.on_commit` to `WaretraceRealtimeConsumer`.
- `LiveEventsView` and `App.tsx` consume the WebSocket stream directly instead of polling every 4 seconds (retaining fallback polling only if WebSocket connectivity drops).
