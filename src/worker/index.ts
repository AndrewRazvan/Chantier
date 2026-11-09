import { loadConfig } from '../config.js';
import { createDatabase } from '../data/db.js';
import { createLogger } from '../logger.js';

const POLL_INTERVAL_MS = 5_000;

const config = loadConfig();
const logger = createLogger(config.logLevel, 'worker');
const db = createDatabase(config.databaseUrl);

// The outbox sender, plan generator and hold-expiry sweeper plug in here.
async function tick(): Promise<void> {
  await db.ping();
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
