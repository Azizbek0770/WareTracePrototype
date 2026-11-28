# WARETRACE Real vs. Simulated Capability Matrix

WARETRACE strictly distinguishes persisted operational systems from simulated robotics, heuristic optimization, and browser-optional capabilities.

| Capability | Status in This Build | Implementation & Transparency Notes |
| --- | --- | --- |
| **SQLite Relational Persistence & Forward-Only Migrations** | **REAL** | `better-sqlite3` (`WAL`, `foreign_keys = ON`) with migrations `0001`–`0007` and deterministic fixtures (`RIX-DEMO`, `HEL-HUB`). |
| **Deterministic Inventory Reconciliation Engine** | **REAL** | Pure TypeScript engine (`src/domain/reconciliation.ts`) classifying `MISSING`, `EXCESS`, `MATCH`, `STALE_SNAPSHOT`, `UNREGISTERED_HU`, `MISPLACED_HU`, `INCORRECT_BIN_ASSOCIATION`, and `INCOMPLETE_COVERAGE`. Missing observations are never treated as zero. |
| **Non-Mutating Observation & Review Governance** | **REAL** | `POST /api/v1/audits/:id/observations/events` deduplicates `event_id` (HTTP `409`), persists immutable observations, and never rewrites `expected_inventory`. |
| **Role-Based Access Control (RBAC)** | **REAL (Demo Session / Optional Passcode)** | Server-side Bearer token verification enforcing `SUPERVISOR`/`ADMIN` privileges for closing findings, approving scenarios, and resetting fixtures. Transparently labeled `DEMO_SESSION` unless `WARETRACE_SUPERVISOR_PASSCODE` is set. |
| **Receiving Lookup & Quarantine Segregation** | **REAL** | Persisted lookup across HU/SKU/Bin codes; `FAIL` inspections deterministically move HUs into quarantine (`Q-01`), update `quarantined_quantity`, and append ledger records. |
| **Browser Camera Barcode Scanning** | **BROWSER-OPTIONAL + MANUAL FALLBACK** | Requests `getUserMedia` camera access when supported; falls back cleanly to manual barcode/HU input when unavailable or denied. |
| **3D Digital Twin & 2D Floorplan Fallback** | **REAL 3D / 2D RENDERING** | Three.js interactive warehouse scene driven by live database rack/bin coordinates (`pos_x`, `pos_y`, `pos_z`, `standoff_x`, `standoff_z`), stable UUID raycasting, plus interactive 2D SVG floorplan fallback and `webglcontextlost` recovery. |
| **A* Aisle Pathfinding** | **REAL ALGORITHM** | 8-connected corner-safe A* over an occupancy grid derived from persisted rack geometry (`src/domain/pathfinding.ts`). |
| **AMR Motion, Mast & POV Sensor Scan** | **SIMULATED** | Explicit finite state machine (`src/domain/amrStateMachine.ts`) driving kinematic interpolation, mast extension, and synthetic HUD camera canvas. Tagged `SIMULATED_AMR` / `origin = SIMULATED`. No physical robot hardware connected. |
| **Knowledge Intelligence (Isolated RAG)** | **REAL RETRIEVAL; CONFIG-DEPENDENT LLM** | Real Markdown/TXT/PDF ingestion, SHA-256 dedupe, heading-aware line-numbered chunking, and hybrid BM25 + vector retrieval. Uses server-side Gemini (`@google/genai`) when `GEMINI_API_KEY` is configured; transparently enters `OFFLINE_RETRIEVAL` mode with verbatim line citations otherwise. |
| **Optimization Laboratory (Repackaging, Storage, Audit Priority)** | **HEURISTIC** | Deterministic heuristic evaluators (`src/domain/optimization.ts`) labeled explicitly as heuristics (never falsely claiming global optimality) and never inventing missing SKU valuations. |
| **Analytics & Cost Model** | **REAL PERSISTED COUNTS + USER-ASSUMPTION CALCULATOR** | Operational (`LIVE`) and synthetic (`SIMULATED`) metrics are counted separately from SQLite. Financial estimates require user-editable assumptions and separate gross potential labour value from net monthly impact. |

## Known Limitations & Production Deployment Requirements

1. **Authentication**: Replace in-memory demo session tokens with enterprise OIDC/SSO (e.g., Auth0, Okta, or Azure AD) and persistent session/audit identity before production deployment.
2. **External Repository Integration**: External GitHub source (`RobotHack-WARETRACE-Prototype`) was inaccessible from this environment; see `INTEGRATION_GUIDE.md` for merging schemas and routes.
3. **PDF Extraction**: Complex multi-column or scanned image PDFs require an external OCR/PDF parser service; this build extracts embedded UTF-8/text streams cleanly and rejects binary streams with no readable text.
4. **Database Scaling**: SQLite (`better-sqlite3`) is ideal for single-node edge/facility pilots; migrate to PostgreSQL with connection pooling for multi-site high-concurrency deployments.
