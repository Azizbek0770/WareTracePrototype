# WARETRACE — Industrial Warehouse Intelligence

WARETRACE is a warehouse inventory audit, 3D digital twin, simulated AMR mission control, and grounded SOP RAG platform built with:

- **Frontend**: React 19, TypeScript, Tailwind CSS v4, Three.js (`WarehouseTwin3D`), Recharts, and a native WebSocket realtime client (`src/lib/realtimeClient.ts`).
- **Backend**: **Python Django 6 + Django REST Framework + Django Channels (ASGI WebSockets via Uvicorn)** in [`backend/`](backend/).
- **Database**: **Supabase PostgreSQL** (`SUPABASE_DB_URL` / `DATABASE_URL` with `psycopg`), plus an automatic local SQLite fallback when no Supabase connection URI is configured.

## Run Locally

**Prerequisites:** Node.js `24.x`, Python `3.12+` (`.venv` configured).

1. Install frontend dependencies:
   ```bash
   npm install
   ```
2. Install Python backend dependencies (if not already using `.venv`):
   ```bash
   python -m venv .venv
   .venv/Scripts/pip install -r backend/requirements.txt
   ```
3. Configure `.env` (or `.env.local`) from `.env.example`:
   - Set `SUPABASE_DB_URL` (your Supabase PostgreSQL URI) to connect to Supabase DB.
   - Optionally set `GEMINI_API_KEY` to enable grounded Gemini synthesis in Knowledge Intelligence (defaults to transparent `OFFLINE_RETRIEVAL` mode when omitted).
   - Optionally run [`backend/supabase/enable_realtime.sql`](backend/supabase/enable_realtime.sql) in the Supabase SQL Editor if subscribing via Supabase Realtime replication in addition to Django Channels WebSockets.
4. Run Backend and Frontend in separate terminals (recommended):
   - **Terminal 1 — Django Backend + Admin Panel (`:8000`)**:
     ```bash
     npm run dev:backend
     ```
     - Django Admin Panel: `http://127.0.0.1:8000/` (`http://127.0.0.1:8000/admin/`)
     - Django API + WebSockets: `http://127.0.0.1:8000/api/v1/*` and `ws://127.0.0.1:8000/ws/warehouses/<id>`
   - **Terminal 2 — Frontend Vite App**:
     ```bash
     npm run dev
     ```
     - Frontend UI: `http://localhost:5173` (or run `npm run dev:frontend` for `http://localhost:3000`)
   - *(Optional single-terminal combined launcher: `npm run dev:all`)*

## Production Mode & Security Defaults

- Set `DJANGO_DEBUG="false"`, `WARETRACE_DEMO_MODE="false"`, and strong random values for `DJANGO_SECRET_KEY` and `WARETRACE_SESSION_SECRET` (startup fails fast if secrets are missing or demo mode is enabled in production).
- Set `WARETRACE_SUPERVISOR_PASSCODE` or configure `SUPABASE_JWT_SECRET` so supervisor/admin privileges cannot be elevated without verification.
- WebSocket endpoints (`/ws/warehouses/<id>` and `/ws/events`) require a valid Bearer token (`Authorization: Bearer <token>` or `?token=<token>`).

## Verification & Tests

- TypeScript check: `npm run lint`
- Pure domain unit tests: `npm run test:domain`
- Django REST + Channels WebSocket integration tests: `npm run test:backend`
- Combined suite: `npm test`
- Production frontend build + ASGI serve: `npm run build && npm run start`
