import { Router } from 'express';
import type { SlotService } from '../domain/slot-service.js';
import type { TokenService } from '../domain/token-service.js';
import { getCaller, requireAuth } from './auth.js';

/** Slot routes. Roles, ownership and validation live in the service; this only translates HTTP. */
export function slotRoutes(service: SlotService, tokens: TokenService): Router {
  const router = Router();
  const authenticated = requireAuth(tokens);

  // Declared before /contractors/:contractorId/slots, so "me" is never read as an id.
  router.get('/contractors/me/slots', authenticated, async (req, res) => {
    res.json({ slots: await service.listMine(getCaller(res), req.query) });
  });

  router.post('/contractors/me/slots', authenticated, async (req, res) => {
    const { slot, replayed } = await service.publish(
      getCaller(res),
      req.get('Idempotency-Key'),
      req.body,
    );
    if (replayed) {
      res.set('Idempotency-Replayed', 'true');
    }
    res.status(201).json(slot);
  });

  router.get('/contractors/:contractorId/slots', async (req, res) => {
    res.json({ slots: await service.listOpen(req.params.contractorId, req.query) });
  });

  return router;
}
