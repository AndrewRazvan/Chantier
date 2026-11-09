import { loadConfig } from './config.js';
import { createDatabase } from './data/db.js';
import { createApp } from './interface/app.js';
import { createLogger } from './logger.js';

const config = loadConfig();
const logger = createLogger(config.logLevel, 'api');
const db = createDatabase(config.databaseUrl);

const server = createApp({ db, logger }).listen(config.port, () => {
  logger.info({ port: config.port }, 'api listening');
});

function shutdown(signal: string): void {
  logger.info({ signal }, 'shutting down');
  server.close(() => {
    void db.close().then(() => process.exit(0));
  });
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
