import { readFileSync } from 'node:fs';
import express, { type Express } from 'express';
import swaggerUi from 'swagger-ui-express';
import { parse } from 'yaml';
import type { Database } from '../data/db.js';
import type { AuthService } from '../domain/auth-service.js';
import type { BookingService } from '../domain/booking-service.js';
import type { ContractorService } from '../domain/contractor-service.js';
import type { TokenService } from '../domain/token-service.js';
import type { Logger } from '../logger.js';
import { authRoutes } from './auth.js';
import { bookingRoutes } from './bookings.js';
import { contractorRoutes } from './contractors.js';
import { correlation } from './correlation.js';
import { errorHandler, notFound } from './errors.js';
import { healthRoutes } from './health.js';

export interface AppDependencies {
  db: Pick<Database, 'ping'>;
  logger: Logger;
  authService: AuthService;
  tokens: TokenService;
  contractorService: ContractorService;
  bookingService: BookingService;
}

export function createApp({
  db,
  logger,
  authService,
  tokens,
  contractorService,
  bookingService,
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
  app.use('/v1', contractorRoutes(contractorService));
  app.use('/v1', bookingRoutes(bookingService, tokens));
  // Feature routers mount here, under /v1.

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
