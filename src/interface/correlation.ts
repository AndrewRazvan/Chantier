import { randomUUID } from 'node:crypto';
import type { RequestHandler } from 'express';
import type { Logger } from '../logger.js';

// A caller-supplied id ends up in logs, so only accept a safe shape.
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

export function correlation(logger: Logger): RequestHandler {
  return (req, res, next) => {
    const supplied = req.get('x-correlation-id');
    const correlationId = supplied && SAFE_ID.test(supplied) ? supplied : randomUUID();
    const log = logger.child({ correlationId });

    res.locals.correlationId = correlationId;
    res.locals.log = log;
    res.setHeader('X-Correlation-Id', correlationId);

    const startedAt = performance.now();
    res.on('finish', () => {
      log.info(
        {
          method: req.method,
          path: req.path,
          status: res.statusCode,
          durationMs: Math.round(performance.now() - startedAt),
        },
        'request completed',
      );
    });

    next();
  };
}
