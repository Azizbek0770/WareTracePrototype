<div align="center">
<img width="1200" height="475" alt="GHBanner" src="https://ai.google.dev/static/site-assets/images/share-ais-513315318.png" />
</div>

# Run and deploy your AI Studio app

This contains everything you need to run your app locally.

View your app in AI Studio: https://ai.studio/apps/d0d0f65a-9c77-4cdc-92a8-22d50a1d6a14

## Run Locally

**Prerequisites:**  Node.js


1. Install dependencies:
   `npm install`
2. Set the `GEMINI_API_KEY` in [.env.local](.env.local) to your Gemini API key
3. Run the app:
   `npm run dev`

## Deploy on Vercel

1. Push the repository to GitHub/GitLab/Bitbucket and import it into Vercel (or run `vercel` CLI).
2. `vercel.json` builds the Vite frontend to `dist/`, routes `/api/*` to the Express serverless function at `api/index.ts`, and includes the Linux `better-sqlite3` prebuilt binaries.
3. Optional Environment Variables in Vercel Project Settings:
   - `GEMINI_API_KEY` — enables Gemini synthesis in Knowledge Intelligence (falls back to `OFFLINE_RETRIEVAL` if omitted).
   - `WARETRACE_LLM_MODEL` — defaults to `gemini-4-hydrogen`.
   - `WARETRACE_SUPERVISOR_PASSCODE` — optional passcode gate for `SUPERVISOR`/`ADMIN` sessions.
   - `WARETRACE_SESSION_SECRET` — recommended HMAC signing secret for stateless session tokens across serverless instances.

> **Note on SQLite on Vercel:** Because Vercel serverless filesystems are read-only outside `/tmp`, `WARETRACE_DB_PATH` automatically uses `/tmp/waretrace.sqlite` on Vercel and re-seeds deterministic demo data on cold starts. Operational mutations persist while a serverless container stays warm, rather than across cold starts or multiple instances.
