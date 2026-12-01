import { createHash, randomBytes, randomUUID } from 'node:crypto';
import argon2 from 'argon2';
import { LANGUAGE_CODE, MAX_LANGUAGES, REGIONS, TRADES } from './catalog.js';
import { concurrencyLimit } from './concurrency-limit.js';
import { ProblemError } from './errors.js';
import {
  ACCESS_TOKEN_TTL_SECONDS,
  ROLES,
  type Caller,
  type Role,
  type TokenService,
} from './token-service.js';

export interface UserRecord extends Caller {
  email: string;
  passwordHash: string;
}

export interface NewRefreshToken {
  tokenHash: string;
  expiresAt: Date;
}

export interface ContractorProfile {
  companyName: string;
  trade: string;
  regions: string[];
  /** ISO 639-1 codes. Optional on registration since 0.3.0; empty when not stated. */
  languages: string[];
}

export interface AuthStore {
  /** Creates the account and any contractor profile together. Returns null when the email is taken. */
  createUser(
    email: string,
    passwordHash: string,
    role: Role,
    contractor: ContractorProfile | null,
  ): Promise<UserRecord | null>;
  findUserByEmail(email: string): Promise<UserRecord | null>;
  findContractorProfile(userId: string): Promise<ContractorProfile | null>;
  saveRefreshToken(userId: string, familyId: string, token: NewRefreshToken): Promise<void>;
  /** Atomically swaps a valid token for a new one. Returns null when it cannot be used. */
  rotateRefreshToken(tokenHash: string, replacement: NewRefreshToken): Promise<Caller | null>;
}

export interface Session {
  accessToken: string;
  refreshToken: string;
  tokenType: 'Bearer';
  expiresIn: number;
}

const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MIN_PASSWORD_LENGTH = 12;
const MAX_PASSWORD_LENGTH = 128; // Hashing is expensive, so very long inputs are refused.
const MAX_EMAIL_LENGTH = 254;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const invalidInput = (detail: string) =>
  new ProblemError(422, 'validation_error', 'Request is not valid', detail);

const invalidCredentials = () =>
  new ProblemError(401, 'invalid_credentials', 'Email or password is incorrect');

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

function readCredentials(body: unknown): { email: string; password: string } {
  const { email, password } = (body ?? {}) as Record<string, unknown>;
  if (typeof email !== 'string' || email.length > MAX_EMAIL_LENGTH || !EMAIL_PATTERN.test(email)) {
    throw invalidInput('email must be a valid email address');
  }
  if (typeof password !== 'string' || password.length > MAX_PASSWORD_LENGTH) {
    throw invalidInput(`password must be a string of at most ${MAX_PASSWORD_LENGTH} characters`);
  }
  return { email: email.toLowerCase(), password };
}

function readContractorProfile(value: unknown): ContractorProfile {
  const { companyName, trade, regions, languages } = (value ?? {}) as Record<string, unknown>;
  const name = typeof companyName === 'string' ? companyName.trim() : '';
  if (name.length < 2 || name.length > 120) {
    throw invalidInput('contractor.companyName must be 2 to 120 characters');
  }
  if (typeof trade !== 'string' || !TRADES.includes(trade)) {
    throw invalidInput(`contractor.trade must be one of: ${TRADES.join(', ')}`);
  }
  if (
    !Array.isArray(regions) ||
    regions.length === 0 ||
    !regions.every((region) => REGIONS.includes(region))
  ) {
    throw invalidInput(`contractor.regions must list at least one of: ${REGIONS.join(', ')}`);
  }
  // Optional, so a 0.2.0 client that never sends it still registers.
  if (
    languages !== undefined &&
    (!Array.isArray(languages) ||
      languages.length > MAX_LANGUAGES ||
      !languages.every((code) => typeof code === 'string' && LANGUAGE_CODE.test(code)))
  ) {
    throw invalidInput(
      `contractor.languages must list at most ${MAX_LANGUAGES} two-letter ISO 639-1 codes, such as fr`,
    );
  }
  return {
    companyName: name,
    trade,
    regions: [...new Set<string>(regions)],
    languages: [...new Set<string>((languages as string[] | undefined) ?? [])],
  };
}

/**
 * Argon2 runs on libuv's thread pool (UV_THREADPOOL_SIZE, 4 by default), and so does part
 * of opening a database connection: the DNS lookup and pg's SCRAM-SHA-256 handshake, which
 * uses WebCrypto. A burst of sign-ups used to fill the pool with hashes of about 80 ms each,
 * so a new connection's small jobs queued behind all of them, took longer than the pool's
 * 2 s connection timeout and failed with a 500 (7 of 150 simultaneous sign-ups did).
 * Running at most one fewer hash than there are threads keeps a thread free for that work;
 * extra hashes wait here instead. Hashing is CPU bound, so throughput is unchanged.
 */
const hashing = concurrencyLimit(Math.max(1, (Number(process.env.UV_THREADPOOL_SIZE) || 4) - 1));

export class AuthService {
  // Compared against when the email is unknown, so both login failures take similar time.
  private readonly decoyHash = hashing(() => argon2.hash(randomUUID(), { type: argon2.argon2id }));

  constructor(
    private readonly store: AuthStore,
    private readonly tokens: TokenService,
  ) {}

  async register(body: unknown): Promise<Caller & { email: string }> {
    const { email, password } = readCredentials(body);
    const { role, contractor } = (body ?? {}) as Record<string, unknown>;
    if (password.length < MIN_PASSWORD_LENGTH) {
      throw invalidInput(`password must be at least ${MIN_PASSWORD_LENGTH} characters`);
    }
    if (!ROLES.includes(role as Role)) {
      throw invalidInput(`role must be one of: ${ROLES.join(', ')}`);
    }

    const profile = role === 'contractor' ? readContractorProfile(contractor) : null;

    const passwordHash = await hashing(() => argon2.hash(password, { type: argon2.argon2id }));
    const user = await this.store.createUser(email, passwordHash, role as Role, profile);
    if (!user) {
      throw new ProblemError(409, 'email_taken', 'This email is already registered');
    }
    return { id: user.id, email: user.email, role: user.role };
  }

  async login(body: unknown): Promise<Session> {
    const { email, password } = readCredentials(body);
    const user = await this.store.findUserByEmail(email);
    const hash = user?.passwordHash ?? (await this.decoyHash);
    const matches = await hashing(() => argon2.verify(hash, password));
    if (!user || !matches) {
      throw invalidCredentials();
    }

    const refresh = this.newRefreshToken();
    await this.store.saveRefreshToken(user.id, randomUUID(), refresh.record);
    return this.session(user, refresh.value);
  }

  async refresh(body: unknown): Promise<Session> {
    const { refreshToken } = (body ?? {}) as Record<string, unknown>;
    if (typeof refreshToken !== 'string') {
      throw invalidInput('refreshToken is required');
    }

    const next = this.newRefreshToken();
    const caller = await this.store.rotateRefreshToken(hashToken(refreshToken), next.record);
    if (!caller) {
      throw new ProblemError(401, 'invalid_refresh_token', 'Refresh token is invalid or expired');
    }
    return this.session(caller, next.value);
  }

  async describeCaller(caller: Caller): Promise<Caller & { contractor: ContractorProfile | null }> {
    const contractor =
      caller.role === 'contractor' ? await this.store.findContractorProfile(caller.id) : null;
    return { ...caller, contractor };
  }

  private newRefreshToken() {
    const value = randomBytes(32).toString('base64url');
    return {
      value,
      record: {
        tokenHash: hashToken(value),
        expiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL_MS),
      },
    };
  }

  private async session(caller: Caller, refreshToken: string): Promise<Session> {
    return {
      accessToken: await this.tokens.issueAccessToken({ id: caller.id, role: caller.role }),
      refreshToken,
      tokenType: 'Bearer',
      expiresIn: ACCESS_TOKEN_TTL_SECONDS,
    };
  }
}
