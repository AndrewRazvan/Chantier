import { Router } from 'express';
import type { ContractorService } from '../domain/contractor-service.js';

/** Public contractor routes. Validation lives in the service; this only translates HTTP. */
export function contractorRoutes(service: ContractorService): Router {
  const router = Router();

  router.get('/contractors', async (req, res) => {
    res.json({ contractors: await service.search(req.query) });
  });

  return router;
}
