import { Router } from 'express';
import type { ContractorService } from '../domain/contractor-service.js';
import type { TokenService } from '../domain/token-service.js';
import { getCaller, requireAuth } from './auth.js';

/** Contractor routes. Validation and roles live in the service; this only translates HTTP. */
export function contractorRoutes(service: ContractorService, tokens: TokenService): Router {
  const router = Router();

  // Public: no token needed to search.
  router.get('/contractors', async (req, res) => {
    res.json({ contractors: await service.search(req.query) });
  });

  router.patch('/contractors/me', requireAuth(tokens), async (req, res) => {
    res.json(await service.updateProfile(getCaller(res), req.body));
  });

  return router;
}
