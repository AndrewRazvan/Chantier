import { Router, type RequestHandler, type Response } from 'express';
import type { AuthService } from '../domain/auth-service.js';
import { ProblemError } from '../domain/errors.js';
import type { Caller, Role, TokenService } from '../domain/token-service.js';

const BEARER = /^Bearer ([A-Za-z0-9._~+/=-]+)$/;

/** Rejects unauthenticated requests. Handlers then read the identity with `getCaller(res)`. */
export function requireAuth(tokens: TokenService): RequestHandler {
  return async (req, res, next) => {
    res.setHeader('WWW-Authenticate', 'Bearer');
    const token = BEARER.exec(req.get('authorization') ?? '')?.[1];
    if (!token) {
      throw new ProblemError(401, 'invalid_token', 'Access token is missing or invalid');
    }
    res.locals.caller = await tokens.verifyAccessToken(token);
    res.removeHeader('WWW-Authenticate');
    next();
  };
}

/** Use after `requireAuth`. */
export function requireRole(...roles: Role[]): RequestHandler {
  return (_req, res, next) => {
    if (!roles.includes(getCaller(res).role)) {
      throw new ProblemError(403, 'forbidden', 'This role cannot perform this operation');
    }
    next();
  };
}

export function getCaller(res: Response): Caller {
  return res.locals.caller as Caller;
}

export function authRoutes(service: AuthService, tokens: TokenService): Router {
  const router = Router();

  router.post('/auth/register', async (req, res) => {
    res.status(201).json(await service.register(req.body));
  });

  router.post('/auth/login', async (req, res) => {
    res.set('Cache-Control', 'no-store').json(await service.login(req.body));
  });

  router.post('/auth/refresh', async (req, res) => {
    res.set('Cache-Control', 'no-store').json(await service.refresh(req.body));
  });

  router.get('/me', requireAuth(tokens), async (_req, res) => {
    res.json(await service.describeCaller(getCaller(res)));
  });

  return router;
}
