export interface Config {
  port: number;
  databaseUrl: string;
  logLevel: string;
  /** Mailpit base URL. The API does not send mail; the worker does. */
  mailpitUrl: string;
}

export interface AuthConfig {
  privateKeyFile: string;
  retiredPublicKeyFile?: string;
  issuer: string;
  audience: string;
}

export function loadAuthConfig(env: NodeJS.ProcessEnv = process.env): AuthConfig {
  const privateKeyFile = env.JWT_PRIVATE_KEY_FILE;
  if (!privateKeyFile) {
    throw new Error('JWT_PRIVATE_KEY_FILE is required');
  }

  return {
    privateKeyFile,
    retiredPublicKeyFile: env.JWT_RETIRED_PUBLIC_KEY_FILE,
    issuer: env.JWT_ISSUER ?? 'chantier-api',
    audience: env.JWT_AUDIENCE ?? 'chantier-clients',
  };
}

export interface RateLimitConfig {
  projectsPerMinute: number;
  bookingsPerMinute: number;
}

function perMinute(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const value = Number(env[name] ?? fallback);
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive whole number`);
  }
  return value;
}

/** Each limit is also the burst: a caller can spend a whole minute's worth at once. */
export function loadRateLimitConfig(env: NodeJS.ProcessEnv = process.env): RateLimitConfig {
  return {
    projectsPerMinute: perMinute(env, 'RATE_LIMIT_PROJECTS_PER_MINUTE', 5),
    bookingsPerMinute: perMinute(env, 'RATE_LIMIT_BOOKINGS_PER_MINUTE', 10),
  };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is required');
  }

  const port = Number(env.PORT ?? 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be a valid port number');
  }

  return {
    port,
    databaseUrl,
    logLevel: env.LOG_LEVEL ?? 'info',
    mailpitUrl: env.MAILPIT_URL ?? 'http://127.0.0.1:8025',
  };
}
