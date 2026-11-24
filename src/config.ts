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

export interface LlmConfig {
  baseUrl: string;
  model: string;
  apiKey: string;
  timeoutMs: number;
}

/**
 * Null when no key is set: the worker then plans from templates only. A key without a
 * model is an error rather than a silent template-only run.
 */
export function loadLlmConfig(env: NodeJS.ProcessEnv = process.env): LlmConfig | null {
  const apiKey = env.LLM_API_KEY?.trim();
  if (!apiKey) {
    return null;
  }
  const model = env.LLM_MODEL?.trim();
  if (!model) {
    throw new Error('LLM_MODEL is required when LLM_API_KEY is set');
  }
  const baseUrl = env.LLM_BASE_URL?.trim() || 'https://api.groq.com/openai/v1';
  if (!URL.canParse(baseUrl)) {
    throw new Error('LLM_BASE_URL must be a URL');
  }
  const timeoutMs = Number(env.LLM_TIMEOUT_MS ?? 10_000);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > 60_000) {
    throw new Error('LLM_TIMEOUT_MS must be a whole number of milliseconds from 1000 to 60000');
  }
  return { baseUrl, model, apiKey, timeoutMs };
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
