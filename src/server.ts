import { readFileSync } from 'node:fs';
import { loadAuthConfig, loadConfig } from './config.js';
import { AuthRepository } from './data/auth-repository.js';
import { BookingRepository } from './data/booking-repository.js';
import { ContractorRepository } from './data/contractor-repository.js';
import { createDatabase } from './data/db.js';
import { ProjectRepository } from './data/project-repository.js';
import { SlotRepository } from './data/slot-repository.js';
import { AuthService } from './domain/auth-service.js';
import { BookingService } from './domain/booking-service.js';
import { ContractorService } from './domain/contractor-service.js';
import { ProjectService } from './domain/project-service.js';
import { SlotService } from './domain/slot-service.js';
import { TokenService } from './domain/token-service.js';
import { createApp } from './interface/app.js';
import { createLogger } from './logger.js';

const config = loadConfig();
const authConfig = loadAuthConfig();
const logger = createLogger(config.logLevel, 'api');
const db = createDatabase(config.databaseUrl);

const tokens = await TokenService.create({
  privateKeyPem: readFileSync(authConfig.privateKeyFile, 'utf8'),
  retiredPublicKeyPem: authConfig.retiredPublicKeyFile
    ? readFileSync(authConfig.retiredPublicKeyFile, 'utf8')
    : undefined,
  issuer: authConfig.issuer,
  audience: authConfig.audience,
});
const authService = new AuthService(new AuthRepository(db.pool), tokens);
const contractorService = new ContractorService(new ContractorRepository(db.pool));
const bookingService = new BookingService(new BookingRepository(db.pool));
const projectService = new ProjectService(new ProjectRepository(db.pool));
const slotService = new SlotService(new SlotRepository(db.pool));

const app = createApp({
  db,
  logger,
  authService,
  tokens,
  contractorService,
  bookingService,
  projectService,
  slotService,
});
const server = app.listen(config.port, () => {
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
