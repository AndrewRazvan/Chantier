import { Router } from 'express';
import type { BookingService } from '../domain/booking-service.js';
import type { RateLimiter } from '../domain/rate-limiter.js';
import type { TokenService } from '../domain/token-service.js';
import { getCaller, requireAuth } from './auth.js';
import { rateLimit } from './rate-limit.js';

/** Booking routes. Roles, ownership and validation live in the service; this only translates HTTP. */
export function bookingRoutes(
  service: BookingService,
  tokens: TokenService,
  limiter: Pick<RateLimiter, 'take'>,
): Router {
  const router = Router();
  const authenticated = requireAuth(tokens);

  router.post('/bookings', authenticated, rateLimit(limiter, 'create_booking'), async (req, res) => {
    const { booking, replayed } = await service.create(
      getCaller(res),
      req.get('Idempotency-Key'),
      req.body,
    );
    if (replayed) {
      res.set('Idempotency-Replayed', 'true');
    }
    res.status(201).location(`/v1/bookings/${booking.id}`).json(booking);
  });

  router.get('/bookings', authenticated, async (req, res) => {
    res.json({ bookings: await service.list(getCaller(res), req.query.status) });
  });

  router.get('/bookings/:bookingId', authenticated, async (req, res) => {
    res.json(await service.find(getCaller(res), req.params.bookingId));
  });

  router.post('/bookings/:bookingId/confirm', authenticated, async (req, res) => {
    res.json(await service.confirm(getCaller(res), req.params.bookingId));
  });

  router.post('/bookings/:bookingId/decline', authenticated, async (req, res) => {
    res.json(await service.decline(getCaller(res), req.params.bookingId));
  });

  return router;
}
