# WARETRACE Platform Architecture

## 1. Core Design Principle

**An observation is not an inventory correction.**

WARETRACE enforces strict separation between:
1. **Expected Inventory Baseline** (`expected_inventory` + append-only `inventory_transactions`),
2. **Immutable Audit Snapshots** (`audit_snapshots`, capturing `expected_quantity` and `record_revision` at audit start),
3. **Immutable Stock Observations** (`stock_observations`, tagged with `source` and `origin = LIVE | SIMULATED`, deduplicated by `event_id`),
4. **Deterministic Reconciliation Findings** (`audit_findings`, pure comparison of snapshot vs. observation),
5. **Append-Only Supervisor Reviews** (`finding_reviews`, requiring RBAC role validation for closing/approving proposals), and
6. **Isolated Knowledge Retrieval & Explanation** (`kb_documents`, `kb_chunks`, `kb_queries`).

No simulated AMR scan, CSV import, manual count observation, or RAG response can ever mutate `expected_inventory.expected_quantity`.

## 2. System Topology

- **Frontend (`/src/`)**: React 19 + TypeScript + Tailwind CSS v4 + Three.js (`WarehouseTwin3D.tsx`) + Recharts (`OptimizationView.tsx`, `AnalyticsView.tsx`).
- **Pure Domain Layer (`/src/domain/`)**: Framework-independent, unit-tested modules:
  - `reconciliation.ts` — Deterministic classification (`MISSING`, `EXCESS`, `MATCH`, `STALE_SNAPSHOT`, `UNREGISTERED_HU`, `MISPLACED_HU`, `INCORRECT_BIN_ASSOCIATION`, `INCOMPLETE_COVERAGE`) and finding state machine transitions.
  - `pathfinding.ts` — Occupancy grid builder from live warehouse rack coordinates and corner-safe 8-connected A* path planner.
  - `amrStateMachine.ts` — Explicit autonomous robot mission lifecycle (`IDLE` → `MISSION_ASSIGNED` → `PLANNING` → `NAVIGATING` → `ALIGNING` → `MAST_EXTENDING` → `SCANNING` → `OBSERVATION_READY` → `RETURNING` → `COMPLETED`, plus `PAUSED`, `CANCELLED`, `ERROR`). Never auto-submits observations.
  - `optimization.ts` — Heuristic 3D carton/repackaging evaluator, storage congestion relocation proposer, and documented multi-criteria audit prioritizer.
  - `ragChunker.ts` — Heading-aware, line-number-preserving chunker, deterministic local feature-hashed embeddings (`waretrace-local-hash-bm25-v1`), index compatibility verifier, and hybrid BM25 + cosine retrieval.
  - `analytics.ts` — Transparent labour-time cost model separating gross potential labour value from net monthly impact.
- **Backend (`/server/`)**: Express + Vite middleware (`server.ts`) with SQLite (`better-sqlite3`, WAL mode, foreign keys enabled).
  - `db.ts` — Forward-only versioned migrations (`0001_warehouse_topology` through `0007_knowledge_and_optimization`) and deterministic seed data (`RIX-DEMO`, `HEL-HUB`, and 4 indexed SOP documents).
  - `api.ts` — REST API (`/api/v1/*`) with in-memory Bearer token sessions, RBAC enforcement (`OPERATOR`, `SUPERVISOR`, `ADMIN`), parameterized SQLite queries, and audit-safe write boundaries.
  - `ragService.ts` — Isolated SOP ingestion, SHA-256 deduplication, server-side Gemini synthesis (`@google/genai`, `gemini-4-hydrogen`) when `GEMINI_API_KEY` is configured, and transparent `OFFLINE_RETRIEVAL` fallback when absent.

## 3. Data Flow: Signature End-to-End Scenario

1. `RIX-DEMO` Bin `A-01` holds `SKU-001` (`Industrial Servo Drive 48V`) with persisted `expected_quantity = 8` (`record_revision = 3`).
2. Operator creates a `SIMULATED` audit session (`POST /api/v1/audits`), snapshotting `A-01` at `expected_quantity = 8`.
3. Operator assigns `AMR-T01` to `A-01` (`POST /api/v1/missions`), computing a real A* route from the charging dock through navigable aisles to `A-01`'s standoff point.
4. `AMR-T01` executes navigation, alignment, telescopic mast extension, and simulated camera scan, halting at `OBSERVATION_READY` with a `SIMULATED_AMR` payload (`observed_quantity = 6`).
5. Operator explicitly clicks **Submit Observation to Audit API** (`POST /api/v1/audits/:auditId/observations/events`). Duplicate `event_id` submissions return HTTP `409`.
6. Operator runs **Deterministic Reconciliation** (`POST /api/v1/audits/:auditId/compare`), persisting a `MISSING` finding (`variance = -2`, `origin = SIMULATED`) while keeping `expected_quantity = 8`.
7. Supervisor opens the finding review drawer, triggers **Explain Investigation Procedure** (`POST /api/v1/knowledge/explain-finding`) for line-cited SOP guidance, and appends a human decision (`POST /api/v1/findings/:findingId/reviews`).
8. Analytics (`GET /api/v1/analytics/:warehouseId`) reflects the updated persisted operational vs. synthetic metrics separately.
