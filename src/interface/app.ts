import { readFileSync } from 'node:fs';
import express, { type Express } from 'express';
import swaggerUi from 'swagger-ui-express';
import { parse } from 'yaml';
import type { Database } from '../data/db.js';
import type { Logger } from '../logger.js';
import { correlation } from './correlation.js';
import { errorHandler, notFound } from './errors.js';
import { healthRoutes } from './health.js';

export interface AppDependencies {
  db: Pick<Database, 'ping'>;
  logger: Logger;
}

export function createApp({ db, logger }: AppDependencies): Express {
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

  // Feature routers mount here, under /v1.

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
