import { readFileSync } from 'node:fs';
import express, { type Express } from 'express';
import swaggerUi from 'swagger-ui-express';
import { parse } from 'yaml';
import type { Database } from '../data/db.js';
import type { AuthService } from '../domain/auth-service.js';
import type { BookingService } from '../domain/booking-service.js';
import type { ContractorService } from '../domain/contractor-service.js';
import type { ProjectService } from '../domain/project-service.js';
import type { RateLimiter } from '../domain/rate-limiter.js';
import type { SlotService } from '../domain/slot-service.js';
import type { TokenService } from '../domain/token-service.js';
import type { Logger } from '../logger.js';
import { authRoutes } from './auth.js';
import { bookingRoutes } from './bookings.js';
import { contractorRoutes } from './contractors.js';
import { correlation } from './correlation.js';
import { errorHandler, notFound } from './errors.js';
import { healthRoutes } from './health.js';
import { projectRoutes } from './projects.js';
import { slotRoutes } from './slots.js';

export interface AppDependencies {
  db: Pick<Database, 'ping'>;
  logger: Logger;
  authService: AuthService;
  tokens: TokenService;
  contractorService: ContractorService;
  bookingService: BookingService;
  projectService: ProjectService;
  slotService: SlotService;
  rateLimiter: Pick<RateLimiter, 'take'>;
}

export function createApp({
  db,
  logger,
  authService,
  tokens,
  contractorService,
  bookingService,
  projectService,
  slotService,
  rateLimiter,
}: AppDependencies): Express {
  const contract = parse(readFileSync('openapi/openapi.yaml', 'utf8')) as object;

  const app = express();
  app.disable('x-powered-by');

  app.use(correlation(logger));
  app.use(express.json({ limit: '100kb' }));

  app.use(healthRoutes(db));
  app.use('/docs', swaggerUi.serve, swaggerUi.setup(contract));
  app.get('/openapi.json', (_req, res) => {
    res.json(contract);
  });
  app.get('/.well-known/jwks.json', (_req, res) => {
    res.json(tokens.jwks);
  });

  app.use('/v1', authRoutes(authService, tokens));
  app.use('/v1', contractorRoutes(contractorService, tokens));
  app.use('/v1', bookingRoutes(bookingService, tokens, rateLimiter));
  app.use('/v1', projectRoutes(projectService, tokens, rateLimiter));
  app.use('/v1', slotRoutes(slotService, tokens));
  // Feature routers mount here, under /v1.

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
