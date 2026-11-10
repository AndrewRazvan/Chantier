import { loadConfig } from '../config.js';
import { createDatabase } from '../data/db.js';
import { PlanRepository } from '../data/plan-repository.js';
import { PlanService } from '../domain/plan-service.js';
import { createLogger } from '../logger.js';

const POLL_INTERVAL_MS = 5_000;
const PLANS_PER_TICK = 10;

const config = loadConfig();
const logger = createLogger(config.logLevel, 'worker');
const db = createDatabase(config.databaseUrl);
const plans = new PlanService(new PlanRepository(db.pool));

// The outbox sender and hold-expiry sweeper plug in here too.
async function tick(): Promise<void> {
  const planned = await plans.planPending(PLANS_PER_TICK);
  if (planned > 0) {
    logger.info({ planned }, 'plans generated');
  }
  logger.debug('worker tick');
}

const timer = setInterval(() => {
  tick().catch((err: unknown) => {
    logger.error({ err }, 'worker tick failed');
  });
}, POLL_INTERVAL_MS);

logger.info('worker started');

function shutdown(signal: string): void {
  logger.info({ signal }, 'shutting down');
  clearInterval(timer);
  void db.close().then(() => process.exit(0));
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
