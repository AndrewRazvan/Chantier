import { loadConfig, loadLlmConfig } from '../config.js';
import { createDatabase } from '../data/db.js';
import { HoldExpiryRepository } from '../data/hold-expiry-repository.js';
import { NotificationRepository } from '../data/notification-repository.js';
import { PlanRepository } from '../data/plan-repository.js';
import { HoldExpiryService } from '../domain/hold-expiry-service.js';
import { NotificationService } from '../domain/notification-service.js';
import { PlanService } from '../domain/plan-service.js';
import { createLogger } from '../logger.js';
import { OpenAiCompatiblePlanner } from './llm-planner.js';
import { MailpitMailer } from './mailpit.js';

const POLL_INTERVAL_MS = 5_000;
const PLANS_PER_TICK = 10;
const NOTICES_PER_TICK = 10;
const HOLDS_PER_TICK = 10;

const config = loadConfig();
const logger = createLogger(config.logLevel, 'worker');
const db = createDatabase(config.databaseUrl);
const llm = loadLlmConfig();
// Without a key the worker plans from templates only. The key itself is never logged.
const plans = new PlanService(
  new PlanRepository(db.pool),
  llm ? new OpenAiCompatiblePlanner(llm) : undefined,
  (outcome) => {
    if (outcome.llmRejected) {
      logger.warn(outcome, 'llm plan not used; fell back to the template');
    } else {
      logger.info(outcome, 'project planned');
    }
  },
);
const holds = new HoldExpiryService(new HoldExpiryRepository(db.pool));
const notifications = new NotificationService(
  new NotificationRepository(db.pool),
  new MailpitMailer(config.mailpitUrl),
);

// A failed notice does not release its slot; the hold expiring does. Holds are swept
// before notices go out, so the homeowner's expiry notice can leave on the same tick.
async function tick(): Promise<void> {
  const planned = await plans.planPending(PLANS_PER_TICK);
  if (planned > 0) {
    logger.info({ planned }, 'plans generated');
  }
  const expired = await holds.expireDue(HOLDS_PER_TICK);
  if (expired > 0) {
    logger.info({ expired }, 'expired holds released');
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

logger.info({ planner: llm ? { baseUrl: llm.baseUrl, model: llm.model } : 'templates only' }, 'worker started');

function shutdown(signal: string): void {
  logger.info({ signal }, 'shutting down');
  clearInterval(timer);
  void db.close().then(() => process.exit(0));
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
