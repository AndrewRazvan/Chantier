import { Router } from 'express';
import type { Database } from '../data/db.js';
import { ProblemError } from '../domain/errors.js';

export function healthRoutes(db: Pick<Database, 'ping'>): Router {
  const router = Router();

  // Liveness must not touch the database: a database outage should not restart the API.
  router.get('/healthz', (_req, res) => {
    res.json({ status: 'ok' });
  });

  router.get('/readyz', async (_req, res) => {
    try {
      await db.ping();
    } catch {
      throw new ProblemError(503, 'not_ready', 'Service is not ready');
    }
    res.json({ status: 'ready' });
  });

  return router;
}
