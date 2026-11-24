import type { RequestHandler } from 'express';
import { ProblemError } from '../domain/errors.js';
import type { RateLimitedOperation, RateLimiter } from '../domain/rate-limiter.js';
import { getCaller } from './auth.js';

/**
 * Use after `requireAuth`, so the bucket belongs to the verified caller. It runs before
 * the handler, so a refused request costs one small query and touches nothing else.
 */
export function rateLimit(
  limiter: Pick<RateLimiter, 'take'>,
  operation: RateLimitedOperation,
): RequestHandler {
  return async (_req, res, next) => {
    const decision = await limiter.take(getCaller(res), operation);
    if (!decision.allowed) {
      res.set('Retry-After', String(decision.retryAfterSeconds));
      throw new ProblemError(
        429,
        'rate_limited',
        'Too many requests',
        `Try again in ${decision.retryAfterSeconds} seconds`,
      );
    }
    next();
  };
}
