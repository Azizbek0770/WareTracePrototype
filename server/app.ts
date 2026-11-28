import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { createApiRouter } from './api.js';
import { initDatabase } from './db.js';

/**
 * Creates the Express application mounting the WARETRACE REST API and health probe
 * without binding a TCP port, allowing reuse in both local Node servers and Vercel functions.
 */
export function createApiApp(): Express {
  const app = express();

  app.use(express.json({ limit: '3mb' }));

  // Ensure SQLite schema and deterministic fixtures exist before handling API requests
  app.use('/api', (_req: Request, _res: Response, next: NextFunction) => {
    try {
      initDatabase();
      next();
    } catch (err) {
      next(err);
    }
  });

  // Mount versioned WARETRACE API
  app.use('/api/v1', createApiRouter());

  // Health probe
  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ status: 'ok', service: 'waretrace-reference-server' });
  });

  // Return structured JSON for unmatched API routes rather than falling back to SPA HTML
  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    const message = err instanceof Error ? err.message : 'Internal server error.';
    res.status(500).json({ error: message });
  });

  return app;
}
