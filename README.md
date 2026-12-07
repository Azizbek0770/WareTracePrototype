# WARETRACE — Industrial Warehouse Intelligence Platform

**WARETRACE** is a full-stack warehouse inventory audit, 3D digital twin, simulated AMR/shuttle mission control, heuristic optimization, and grounded procedural RAG platform.

> **Core Design Principle:** *An observation is not an inventory correction.*
> Physical counts, CSV imports, simulated AMR scans, and SOP explanations **never** silently overwrite expected stock baselines. Discrepancies are persisted as immutable observations, evaluated deterministically against frozen audit snapshots, and governed by append-only supervisor reviews.

<p align="center">
  <img src="screenshots/enh-01-command.png" alt="WARETRACE Command Center" width="100%" />
</p>

---

## Table of Contents

1. [Platform Highlights & Real vs. Simulated Boundaries](#platform-highlights--real-vs-simulated-boundaries)
2. [Visual Tour & Workspace Parts](#visual-tour--workspace-parts)
   - [1. Operations](#1-operations)
   - [2. Audit & Spatial Twin](#2-audit--spatial-twin)
   - [3. Intelligence & Impact](#3-intelligence--impact)
   - [4. Mobile & Responsive Shell](#4-mobile--responsive-shell)
3. [System Architecture & Codebase Map](#system-architecture--codebase-map)
4. [Dual-Language Domain Parity (`src/domain` ↔ `backend`)](#dual-language-domain-parity-srcdomain--backend)
5. [Database Schema & Seeded Fixtures](#database-schema--seeded-fixtures)
6. [REST API & Realtime WebSocket Endpoints](#rest-api--realtime-websocket-endpoints)
7. [Getting Started (Local Development)](#getting-started-local-development)
8. [Environment Variables](#environment-variables)
9. [Verification & Tests](#verification--tests)
10. [Further Documentation](#further-documentation)

---

## Platform Highlights & Real vs. Simulated Boundaries

WARETRACE explicitly separates persisted operational systems (`LIVE`) from simulated robotics (`SIMULATED`) and heuristic evaluators (see [`CAPABILITY_MATRIX.md`](CAPABILITY_MATRIX.md) for the full contract):

| Layer | Status | Backing Implementation |
| --- | --- | --- |
| **Operational Persistence** | **REAL** | Django 6 + DRF + `psycopg` with Supabase PostgreSQL (`SUPABASE_DB_URL` / `DATABASE_URL`) and automatic local SQLite fallback (`WARETRACE_DB_PATH`). |
| **Realtime Sync & Event Stream** | **REAL** | Django Channels ASGI (`uvicorn`) pushing post-commit `system.event`, `warehouse.updated`, `mission.telemetry`, `notification.*`, and `demo.reset` events over WebSockets. |
| **Inventory Reconciliation** | **REAL** | Deterministic comparison of frozen `AuditSnapshot` baselines vs. deduplicated `StockObservation` events (`event_id` idempotency, HTTP `409` on replay). |
| **RBAC & Governance** | **REAL** | Stateless HMAC `wt1.*` session tokens (plus optional Supabase JWT & `WARETRACE_SUPERVISOR_PASSCODE` elevation) enforcing `OPERATOR` / `SUPERVISOR` / `ADMIN` gates. |
| **3D Twin & 2D Floorplan** | **REAL RENDERING** | Three.js scene (`WarehouseTwin3D.tsx`) built from persisted rack/bin coordinates (`pos_x`, `pos_y`, `pos_z`, `standoff_x`, `standoff_z`), plus 2D SVG fallback. |
| **Aisle Pathfinding** | **REAL ALGORITHM** | Corner-safe 8-connected A* over a dynamic occupancy grid built from live rack geometry. |
| **AMR-T01 & Shuttle AMR-S02** | **SIMULATED** | Client-driven finite state machines (`amrStateMachine.ts`, `putawayShuttleMachine.ts`) emitting `SIMULATED_AMR` / `origin = SIMULATED` telemetry. No physical robot connected. |
| **Knowledge Intelligence (RAG)** | **REAL RETRIEVAL** | Heading-aware line-numbered SOP chunking + hybrid BM25 & 128d FNV-1a vector search. Uses Gemini (`google-genai`) when `GEMINI_API_KEY` is set; falls back to `OFFLINE_RETRIEVAL`. |
| **Optimization Laboratory** | **HEURISTIC** | Constraint-validated 3D carton fitting, storage pressure slotting, and documented multi-criteria audit prioritization. |

---

## Visual Tour & Workspace Parts

The frontend shell in [`src/App.tsx`](src/App.tsx) organizes **11 workspaces** into **3 navigation groups**, alongside a top bar featuring a warehouse switcher (`RIX-DEMO` / `HEL-HUB`), global bin/SKU/HU/finding search, RAG mode indicator, live notification bell, RBAC role switcher (`Marcus Chen · OPERATOR`, `Elena Rostova · SUPERVISOR`, `Soren Lindqvist · ADMIN`), and a one-click **Reset Demo Fixtures** control.

### 1. Operations

#### Command Center (`src/views/CommandCenterView.tsx`)
Provides the facility health KPI strip (**Expected Available Stock**, **Quarantined Units**, **Active Audits**, **Review Backlog**, **Observed Accuracy**), a reproducible guided A-01 AMR shortage scenario, the unresolved findings review queue, the append-only inventory ledger timeline, and the embedded live event stream. Each page also includes a collapsible [`PageGuideStrip`](src/components/PageGuideStrip.tsx) mapping WARETRACE entities directly to **SAP S/4HANA & EWM OData V4 / CloudEvents** contracts.

<p align="center">
  <img src="screenshots/enh-r2-01-command-sap.png" alt="Command Center with SAP EWM OData V4 Guide Strip" width="100%" />
</p>

#### Inventory & Locations (`src/views/InventoryView.tsx`)
- Search and filter `expected_inventory` positions across zones (`Z-STG-A/B/C`, `Z-RCV`, `Z-DSP`, `Z-QRN`), aisles, bins, and SKUs.
- Inspect handling units (`HandlingUnit`) per bin and execute persisted bin-to-bin transfers (`POST /api/v1/warehouses/:id/transfers`), optionally dispatching the `AMR-S02` putaway shuttle in the 3D Twin.
- Jump straight from any inventory row to the bin inside the 3D Digital Twin (`onInspectBinInTwin`).

#### Receiving & Identification (`src/views/ReceivingInspectionView.tsx`, `mode="receiving"`)
- Supports browser camera barcode capture (`navigator.mediaDevices.getUserMedia`) with a manual fallback input for HU/SKU/Bin lookup (`POST /api/v1/warehouses/:id/receiving/lookup`).
- Registers new inbound handling units at `RCV-01` (`POST /api/v1/warehouses/:id/receiving/register`) and queues `AMR-S02` putaway jobs.

#### Inspection & Quarantine (`src/views/ReceivingInspectionView.tsx`, `mode="inspection"`)
- Executes a 4-point inbound QA checklist (packaging integrity, label legibility, tamper seal, manifest quantity) via `POST /api/v1/warehouses/:id/inspections`.
- On `FAIL`, deterministically moves the handling unit to Quarantine Cage `QRN-01`, increments `quarantined_quantity` (excluding it from pickable stock), records an `InspectionRecord` + `InventoryTransaction`, and raises a `CRITICAL` system event.

---

### 2. Audit & Spatial Twin

#### 3D Warehouse Digital Twin & Robot Mission Control (`src/views/DigitalTwinMissionView.tsx`, `src/components/WarehouseTwin3D.tsx`)
Built with Three.js (`OrbitControls`, `RoomEnvironment`, raycasting by stable bin UUID, and `webglcontextlost` recovery):

- **7 Spatial Overlays:** `Inventory`, `Occupancy`, `Capacity`, `Discrepancies`, `Mission Route`, `AMR Target`, and `Quarantine`.
- **Camera Presets:** `Isometric`, `Top-Down`, `Receiving`, `Aisle 1`, `Aisle 2`, `Aisle 3`, `Focus Bin`, `Follow AMR-T01`, and `Follow AMR-S02`.
- **Two Simulated Autonomous Vehicles:**
  - **`AMR-T01` (Audit Robot with Telescopic Mast):** Plans collision-free A* routes to any bin (`POST /api/v1/missions`), traverses waypoints, extends its mast to the target rack level, captures a synthetic HUD scan, and stages the reading in the **AMR Observation Gate** for explicit operator submission.
  - **`AMR-S02` (Receiving Conveyor & Putaway Shuttle):** Activates on receiving, inspection, or relocation events to carry boxes from `RCV-01` into the assigned aisle/bin and park empty.

<table>
  <tr>
    <td width="50%">
      <img src="screenshots/enh-r2-03-twin-polished.png" alt="3D Warehouse Digital Twin Isometric View" />
      <p align="center"><em>Isometric 3D Twin with A* Mission Route overlay (<code>RIX-DEMO</code>, 36m × 24m)</em></p>
    </td>
    <td width="50%">
      <img src="screenshots/enh-05-twin-aisle3.png" alt="3D Digital Twin Aisle 3 Close-Up" />
      <p align="center"><em>Aisle 3 close-up view with target rack bays and A* route</em></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="screenshots/twin-2-receiving-closeup.png" alt="Receiving Conveyor and AMR-S02 Dock" />
      <p align="center"><em>Receiving Zone (<code>Z-RCV</code>) conveyor &amp; <code>AMR-S02</code> pickup dock</em></p>
    </td>
    <td width="50%">
      <img src="screenshots/twin-3-putaway-active.png" alt="Active AMR-S02 Putaway and Bin Inspector" />
      <p align="center"><em>Active <code>AMR-S02</code> putaway transport into Aisle 2 (<code>C-02</code>) &amp; Bin Inspector</em></p>
    </td>
  </tr>
</table>

#### Simulated AMR Observation Gate & 2D Floorplan Fallback
When `AMR-T01` finishes scanning, it enters `OBSERVATION_READY` and surfaces the reading for explicit operator submission (`POST /api/v1/audits/:id/observations/events`) rather than silently mutating inventory. Environments without WebGL can toggle to the interactive **2D Schematic Floorplan** SVG view at any time.

<table>
  <tr>
    <td width="50%">
      <img src="screenshots/media_1795799422739_2e20295d.jpg" alt="AMR Observation Gate and Discrepancy Highlight" />
      <p align="center"><em><code>OBSERVATION_READY</code> gate, duplicate-locked <code>event_id</code>, and <code>MISSING (-2)</code> highlight</em></p>
    </td>
    <td width="50%">
      <img src="screenshots/enh-06-twin-2d.png" alt="2D Schematic Floorplan Fallback" />
      <p align="center"><em>Interactive 2D SVG floorplan showing zones and A* waypoints</em></p>
    </td>
  </tr>
</table>

#### Inventory Audit Center (`src/views/AuditCenterView.tsx`) & Finding Review Drawer (`src/components/FindingReviewDrawer.tsx`)
- Open `LIVE` or `SIMULATED` audit sessions scoped to the full warehouse or a single bin (freezing `AuditSnapshot` rows at current `inventory_revision`).
- Ingest observations via **Manual Count**, **Barcode Scan**, **CSV Import** (`POST /api/v1/audits/:id/observations/csv`), or **Simulated AMR**, then execute deterministic reconciliation (`POST /api/v1/audits/:id/compare`).
- Clicking any finding opens [`FindingReviewDrawer`](src/components/FindingReviewDrawer.tsx), which retrieves grounded SOP citations with exact line numbers, enforces RBAC on supervisor actions (`APPROVE_ADJUSTMENT_PROPOSAL`, `MARK_RESOLVED`, `DISMISS_FALSE_POSITIVE`), maintains an append-only review trail, and gates explicit `authorized-adjustment` execution on `LIVE` findings.

<p align="center">
  <img src="screenshots/r1-drawer-sop.png" alt="Finding Review Drawer with SOP Citations and Supervisor Actions" width="90%" />
</p>

#### Live Event Feed (`src/views/LiveEventsView.tsx`)
Streams persisted `SystemEvent` records in real time over Django Channels WebSockets (`/ws/warehouses/<id>`), filterable by category (`AMR Status`, `Bin Inspections`, `Role Switches`, `Audits & Reviews`, `SAP Bridge`) with a **CloudEvents 1.0 / SAP Event Mesh** JSON inspector.

<p align="center">
  <img src="screenshots/enh-r2-02-live-events.png" alt="Live Audit and System Event Feed" width="100%" />
</p>

---

### 3. Intelligence & Impact

#### Knowledge Intelligence — Isolated RAG (`src/views/KnowledgeView.tsx`)
- Stores SOP procedures in isolated knowledge tables (`kb_documents`, `kb_chunks`, `kb_queries`) that have zero write access to operational inventory.
- Supports `.md`, `.txt`, and `.pdf` upload/ingestion (`POST /api/v1/knowledge/documents`) with SHA-256 content deduplication, heading-aware chunking with `L<start>-L<end>` provenance, and hybrid BM25 + 128-dimensional FNV-1a feature-hashed retrieval.
- Synthesizes answers via server-side Gemini (`google-genai`) when `GEMINI_API_KEY` is configured, or transparently operates in `OFFLINE_RETRIEVAL` mode with verbatim line citations.

<p align="center">
  <img src="screenshots/r2-knowledge.png" alt="Knowledge Intelligence RAG Workspace" width="100%" />
</p>

#### Optimization Laboratory (`src/views/OptimizationView.tsx`)
- **Repackaging Constraint Evaluator:** Heuristic 3D orthogonal packing across `STANDARD_CARTONS`, validating weight limits and upright fragile-stacking constraints.
- **Storage Slotting Proposals:** Identifies high-pressure bins ($\ge 80\%$ utilization) and proposes split relocations to lower-pressure bays (`Queue Proposal for Approval`).
- **Documented Audit Prioritization:** Ranks bins by open findings, historical variances, observation age, persisted SKU valuation, and distance from the AMR dock, with one-click **Assign AMR**.

<p align="center">
  <img src="screenshots/r2-optimization.png" alt="Optimization Laboratory" width="100%" />
</p>

#### Analytics & Business Impact (`src/views/AnalyticsView.tsx`)
Strictly segregates **Measured Operational Data (`LIVE`)**, **Measured Synthetic Experiments (`SIMULATED`)**, and **Modelled Estimates (`MODELLED_ESTIMATE`)**—synthetic AMR metrics are never blended into live KPIs. Includes a findings breakdown chart (`recharts`) and an editable **Transparent Investigation Labour Cost Model** separating gross potential labour savings from net monthly impact.

<p align="center">
  <img src="screenshots/r1-analytics.png" alt="Analytics and Business Impact" width="100%" />
</p>

---

### 4. Mobile & Responsive Shell

Responsive drawer navigation and stacked KPI/action cards support tablets and handheld warehouse terminals cleanly.

<p align="center">
  <img src="screenshots/enh-07-mobile.png" alt="Mobile Responsive Command Center" width="340" />
</p>

---

## System Architecture & Codebase Map

```text
WareTracePrototype/
├── src/                               # React 19 + TypeScript + Tailwind CSS v4 frontend
│   ├── App.tsx                        # Main shell, RBAC session, WS sync, global search, navigation
│   ├── main.tsx & index.css           # Vite entry & design tokens
│   ├── components/
│   │   ├── WarehouseTwin3D.tsx        # Three.js 3D scene, raycasting, overlays, camera presets, 2D toggle
│   │   ├── FindingReviewDrawer.tsx    # Finding details, inline RAG citations, RBAC reviews & adjustment gate
│   │   └── PageGuideStrip.tsx         # Collapsible quick steps & SAP S/4HANA / EWM mapping strip
│   ├── views/                         # 9 workspace views covering all 11 nav sections
│   │   ├── CommandCenterView.tsx      # Facility KPIs, guided workflow, ledger timeline, live feed
│   │   ├── InventoryView.tsx          # Stock & bin explorer + HU relocation transfers
│   │   ├── ReceivingInspectionView.tsx# Camera/manual lookup, dock registration, QA checklist & quarantine
│   │   ├── AuditCenterView.tsx        # Audit sessions, snapshot freeze, manual/CSV observations, compare
│   │   ├── LiveEventsView.tsx         # WebSocket event stream & CloudEvents 1.0 JSON inspector
│   │   ├── DigitalTwinMissionView.tsx # 3D/2D twin container, AMR-T01 planner, AMR-S02 shuttle, bin inspector
│   │   ├── KnowledgeView.tsx          # Grounded SOP Q&A, corpus table, document ingestion/re-indexing
│   │   ├── OptimizationView.tsx       # Heuristic repackaging, slotting proposals, audit prioritization
│   │   └── AnalyticsView.tsx          # LIVE vs SIMULATED analytics & transparent labour cost model
│   ├── domain/                        # Pure deterministic TypeScript engines + unit tests
│   │   ├── types.ts                   # Shared canonical contracts across UI, API, and domain engines
│   │   ├── reconciliation.ts          # Snapshot vs. observation reconciliation & state machine transitions
│   │   ├── pathfinding.ts             # Rack occupancy grid & 8-connected corner-safe A* planner
│   │   ├── amrStateMachine.ts         # AMR-T01 kinematic, mast, and scan lifecycle
│   │   ├── putawayShuttleMachine.ts   # Receiving conveyor & AMR-S02 putaway shuttle state machine
│   │   ├── optimization.ts            # Heuristic 3D carton fit, storage slotting, audit prioritization
│   │   ├── ragChunker.ts              # Heading-aware chunker, 128d FNV-1a embeddings, hybrid BM25+cosine
│   │   ├── analytics.ts               # Transparent investigation labour cost calculator
│   │   └── domain.test.ts             # Pure Node `tsx --test` suite (8 tests)
│   └── lib/
│       ├── apiClient.ts               # Typed REST client (Bearer token stored strictly in JS memory)
│       └── realtimeClient.ts          # Native WebSocket client with reconnect & status events
├── backend/                           # Python Django 6 + DRF + Channels ASGI backend
│   ├── manage.py & pytest.ini
│   ├── requirements.txt               # Django 6, DRF, Channels, Uvicorn, psycopg, google-genai, pytest
│   ├── config/
│   │   ├── settings.py                # Supabase Postgres / SQLite fallback, Channels layer, CORS, SPA mode
│   │   ├── asgi.py                    # ProtocolTypeRouter (HTTP + WebSocket)
│   │   ├── urls.py                    # /admin/, /api/health, /api/v1/*, optional SPA fallback
│   │   └── wsgi.py
│   ├── core/                          # Auth (wt1.* HMAC + Supabase JWT), RBAC, WS broadcaster, SystemEvents
│   ├── warehouse/                     # Topology/inventory models, receiving/QA/transfers, analytics, seed_waretrace
│   ├── audits/                        # Audit sessions, snapshots, observation ingestion, reconciliation, reviews
│   ├── robotics/                      # A* pathfinding, mission endpoints, WaretraceRealtimeConsumer
│   ├── knowledge/                     # Isolated KB models, RAG chunker, Gemini + OFFLINE_RETRIEVAL service
│   ├── optimization/                  # Heuristic repackaging/slotting, approval scenario workflow
│   ├── supabase/enable_realtime.sql   # Optional Supabase Realtime publication SQL
│   └── tests/                         # Pytest API, WebSocket, and TS↔Python domain parity tests
├── scripts/
│   └── dev.mjs                        # Cross-platform launcher (migrate + seed + Uvicorn ASGI + Vite)
├── data/                              # Default local SQLite fallback DB directory
├── screenshots/                       # UI & 3D Twin reference screenshots
├── ARCHITECTURE.md                    # Core invariant, module topology & WS flow reference
├── CAPABILITY_MATRIX.md               # Transparent Real vs. Simulated vs. Heuristic breakdown
└── INTEGRATION_GUIDE.md               # Upstream migration & ROS 2 / hardware bridge guide
```

---

## Dual-Language Domain Parity (`src/domain` ↔ `backend`)

Core algorithms are implemented in pure TypeScript on the client/test layer and mirrored in Python on the Django backend (verified by `backend/tests/test_domain_parity.py`):

| Capability | TypeScript (`src/domain/`) | Python (`backend/`) |
| --- | --- | --- |
| **Deterministic Reconciliation** | `reconciliation.ts` | `audits/reconciliation.py` |
| **8-Connected A\* Pathfinding** | `pathfinding.ts` | `robotics/pathfinding.py` |
| **Heuristic Optimization** | `optimization.ts` | `optimization/heuristics.py` |
| **SOP Chunker & Hybrid Retrieval** | `ragChunker.ts` | `knowledge/rag_chunker.py` |
| **AMR & Shuttle Kinematics** | `amrStateMachine.ts`, `putawayShuttleMachine.ts` | Persisted mission lifecycle in `robotics/views.py` |

Reconciliation classifies findings into: `MISSING`, `EXCESS`, `MATCH`, `STALE_SNAPSHOT`, `UNREGISTERED_HU`, `MISPLACED_HU`, `INCORRECT_BIN_ASSOCIATION`, and `INCOMPLETE_COVERAGE` (missing observations are **never** treated as zero).

---

## Database Schema & Seeded Fixtures

Django ORM defines **16 tables** across 5 domain apps:

- **`warehouse`**: `warehouses`, `zones`, `racks`, `bins`, `skus`, `expected_inventory`, `handling_units`, `inventory_transactions`, `inspection_records`, `notifications`, `system_events`
- **`audits`**: `audit_sessions`, `audit_snapshots`, `stock_observations`, `audit_findings`, `finding_reviews`
- **`robotics`**: `robot_missions`
- **`knowledge`**: `kb_documents`, `kb_chunks`, `kb_queries`
- **`optimization`**: `optimization_scenarios`

Running `manage.py seed_waretrace` (executed automatically by `scripts/dev.mjs`) seeds:
- **`RIX-DEMO` — Riga Industrial Fulfillment Hub** (`Riga, Latvia · Terminal 4`, `36m × 24m`, 9 racks, 24 bins across Storage Aisles 1–3, Receiving `Z-RCV`, Dispatch `Z-DSP`, and Quarantine `Z-QRN`).
- **`HEL-HUB` — Helsinki Nordic Parts Depot** (`Vantaa, Finland · Logistics Park B`, `28m`, 9 bins).
- **4 Seeded SOPs**: `SOP-INV-04` (Shortage Investigation), `SOP-QRN-02` (Receiving & Quarantine), `SOP-STG-05` (Capacity, Repackaging & Slotting), and `SOP-AMR-07` (Telescopic-Mast AMR Audit Operations).

---

## REST API & Realtime WebSocket Endpoints

All API routes are rooted under `/api/` (proxied automatically by Vite in development via [`vite.config.ts`](vite.config.ts)):

- **Health & Core (`core/urls.py`, `config/urls.py`)**
  - `GET /api/health` · `GET /admin/` (Django Admin Console)
  - `POST /api/v1/auth/session` · `GET /api/v1/system/status`
- **Warehouse & Operations (`warehouse/urls.py`)**
  - `GET /api/v1/warehouses` · `GET /api/v1/warehouses/<id>/bundle` · `GET /api/v1/events`
  - `POST /api/v1/warehouses/<id>/receiving/lookup` · `POST /api/v1/warehouses/<id>/receiving/register`
  - `POST /api/v1/warehouses/<id>/inspections` · `POST /api/v1/warehouses/<id>/transfers`
  - `GET /api/v1/analytics/<id>` · `POST /api/v1/notifications/<id>/acknowledge` · `POST /api/v1/demo/reset`
- **Audits & Governance (`audits/urls.py`)**
  - `POST /api/v1/audits` · `GET /api/v1/audits/<id>`
  - `POST /api/v1/audits/<id>/observations/events` · `POST /api/v1/audits/<id>/observations/csv`
  - `POST /api/v1/audits/<id>/compare`
  - `POST /api/v1/findings/<id>/reviews` · `POST /api/v1/findings/<id>/authorized-adjustment`
- **Robotics & WebSockets (`robotics/urls.py`, `robotics/routing.py`)**
  - `POST /api/v1/missions` · `PATCH /api/v1/missions/<id>`
  - `WS /ws/warehouses/<warehouse_id>` · `WS /ws/events`
- **Knowledge & Optimization (`knowledge/urls.py`, `optimization/urls.py`)**
  - `GET|POST /api/v1/knowledge/documents` · `POST /api/v1/knowledge/documents/<id>/reindex`
  - `POST /api/v1/knowledge/query` · `POST /api/v1/knowledge/explain-finding`
  - `POST /api/v1/optimization/repackaging` · `GET /api/v1/optimization/warehouse/<id>`
  - `POST /api/v1/optimization/scenarios` · `PATCH /api/v1/optimization/scenarios/<id>`

---

## Getting Started (Local Development)

**Prerequisites:** Node.js `24.x`, Python `3.12+`.

1. **Install frontend dependencies:**
   ```bash
   npm install
   ```

2. **Create a Python virtual environment and install backend dependencies:**
   ```bash
   python -m venv .venv
   # Windows PowerShell:
   .venv\Scripts\pip install -r backend\requirements.txt
   # macOS / Linux:
   # .venv/bin/pip install -r backend/requirements.txt
   ```

3. **Configure environment variables:**
   Copy `.env.example` to `.env` (or `.env.local`) and fill in your credentials as needed. With no database URI set, Django automatically falls back to local SQLite at `./data/waretrace_django.sqlite`.

4. **Run the full stack (recommended single command):**
   ```bash
   node scripts/dev.mjs
   ```
   `scripts/dev.mjs` automatically runs `manage.py migrate --noinput`, `manage.py seed_waretrace`, launches the Django Channels ASGI server (`uvicorn`) on `http://127.0.0.1:8000`, and starts Vite on `http://localhost:3000` (proxying `/api` and `/ws` to `:8000`).

   **Or run Backend and Frontend in separate terminals:**
   - **Terminal 1 (Django ASGI + Admin on `:8000`):**
     ```bash
     node scripts/dev.mjs --backend-only
     ```
     - Django Admin Console: `http://127.0.0.1:8000/admin/`
     - Health Check: `http://127.0.0.1:8000/api/health`
   - **Terminal 2 (Vite Frontend on `:5173`):**
     ```bash
     npm run dev
     ```

5. **Production build & single-process ASGI serve:**
   ```bash
   npm run build
   node scripts/dev.mjs --prod
   ```

---

## Environment Variables

See [`.env.example`](.env.example) for the complete template:

| Variable | Purpose | Default / Behavior |
| --- | --- | --- |
| `SUPABASE_DB_URL` / `DATABASE_URL` | Primary Supabase PostgreSQL connection string | Falls back to local SQLite if unset |
| `SUPABASE_DB_PASSWORD` | Optional raw password override (avoids URI percent-encoding) | Optional |
| `SUPABASE_POOLER` | Set `"true"` when using Supabase Transaction Pooler (`:6543`) | `"false"` |
| `WARETRACE_DB_PATH` | Local SQLite path when Postgres URI is unset | `./data/waretrace_django.sqlite` |
| `DJANGO_DEBUG` / `DJANGO_SECRET_KEY` / `DJANGO_ALLOWED_HOSTS` | Standard Django server settings | Debug `"true"`, hosts `"*"` |
| `WARETRACE_SERVE_SPA` | Serve built `dist/index.html` directly from Django | `"false"` (`"true"` in `--prod`) |
| `REDIS_URL` | Optional Redis channel layer for multi-worker Channels | Uses `InMemoryChannelLayer` if unset |
| `GEMINI_API_KEY` | Enables server-side Gemini synthesis in Knowledge Intelligence | Enters `OFFLINE_RETRIEVAL` if unset |
| `WARETRACE_LLM_MODEL` | Gemini model name override | `gemini-4-hydrogen` |
| `WARETRACE_SUPERVISOR_PASSCODE` | Optional passcode gate for `SUPERVISOR` / `ADMIN` session elevation | Demo session mode if unset |
| `WARETRACE_SESSION_SECRET` | HMAC signing secret for `wt1.*` session tokens | Dev fallback secret if unset |

*(Optional: run [`backend/supabase/enable_realtime.sql`](backend/supabase/enable_realtime.sql) in the Supabase SQL Editor if you also subscribe via Supabase Realtime database replication.)*

---

## Production Mode & Security Defaults

- Set `DJANGO_DEBUG="false"`, `WARETRACE_DEMO_MODE="false"`, and strong random values for `DJANGO_SECRET_KEY` and `WARETRACE_SESSION_SECRET` (startup fails fast if secrets are missing or demo mode is enabled in production).
- Set `WARETRACE_SUPERVISOR_PASSCODE` or configure `SUPABASE_JWT_SECRET` so supervisor/admin privileges cannot be elevated without verification.
- WebSocket endpoints (`/ws/warehouses/<id>` and `/ws/events`) require a valid Bearer token (`Authorization: Bearer <token>` or `?token=<token>`).

## Verification & Tests

- **Pure TypeScript domain tests (`src/domain/*.test.ts`):**
  ```bash
  npm run test:domain
  ```
- **Django REST, Channels WebSocket & Python↔TS parity suite (`backend/tests/`):**
  ```bash
  node scripts/dev.mjs --test-backend
  ```
- **TypeScript type-check (excluding Python virtualenvs):**
  ```bash
  npx tsc --noEmit
  ```
  *(Note: if a `venv/` folder exists alongside `.venv/`, add `"venv"` to `exclude` in `tsconfig.json` or pass `--excludeDirectories` via `tsconfig.json` before running `npm run lint`.)*
- **Production bundle check:**
  ```bash
  npm run build
  ```

---

## Further Documentation

- [`ARCHITECTURE.md`](ARCHITECTURE.md) — Core invariants, domain/backend layering, and WebSocket event flows
- [`CAPABILITY_MATRIX.md`](CAPABILITY_MATRIX.md) — Transparent Real vs. Simulated vs. Heuristic capability breakdown
- [`INTEGRATION_GUIDE.md`](INTEGRATION_GUIDE.md) — Schema alignment (`0006_audit_observation_sources`) and connecting a real ROS 2 / hardware AMR bridge
