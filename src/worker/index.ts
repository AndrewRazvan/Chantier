import { loadConfig } from '../config.js';
import { createDatabase } from '../data/db.js';
import { NotificationRepository } from '../data/notification-repository.js';
import { PlanRepository } from '../data/plan-repository.js';
import { NotificationService } from '../domain/notification-service.js';
import { PlanService } from '../domain/plan-service.js';
import { createLogger } from '../logger.js';
import { MailpitMailer } from './mailpit.js';

const POLL_INTERVAL_MS = 5_000;
const PLANS_PER_TICK = 10;
const NOTICES_PER_TICK = 10;

const config = loadConfig();
const logger = createLogger(config.logLevel, 'worker');
const db = createDatabase(config.databaseUrl);
const plans = new PlanService(new PlanRepository(db.pool));
const notifications = new NotificationService(
  new NotificationRepository(db.pool),
  new MailpitMailer(config.mailpitUrl),
);

// The hold-expiry sweeper plugs in here too. A failed notice does not release its slot.
async function tick(): Promise<void> {
  const planned = await plans.planPending(PLANS_PER_TICK);
  if (planned > 0) {
    logger.info({ planned }, 'plans generated');
  }
  const notices = await notifications.dispatchDue(NOTICES_PER_TICK);
  if (notices.sent > 0 || notices.retried > 0 || notices.dead > 0) {
    logger.info(notices, 'notifications dispatched');
  }
  if (notices.dead > 0) {
    logger.error({ dead: notices.dead }, 'notification dead letter flagged for a human');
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
