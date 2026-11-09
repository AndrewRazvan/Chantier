import { createHash, randomBytes, randomUUID } from 'node:crypto';
import argon2 from 'argon2';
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

export interface AuthStore {
  /** Returns null when the email is already registered. */
  createUser(email: string, passwordHash: string, role: Role): Promise<UserRecord | null>;
  findUserByEmail(email: string): Promise<UserRecord | null>;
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

export class AuthService {
  // Compared against when the email is unknown, so both login failures take similar time.
  private readonly decoyHash = argon2.hash(randomUUID(), { type: argon2.argon2id });

  constructor(
    private readonly store: AuthStore,
    private readonly tokens: TokenService,
  ) {}

  async register(body: unknown): Promise<Caller & { email: string }> {
    const { email, password } = readCredentials(body);
    const { role } = (body ?? {}) as Record<string, unknown>;
    if (password.length < MIN_PASSWORD_LENGTH) {
      throw invalidInput(`password must be at least ${MIN_PASSWORD_LENGTH} characters`);
    }
    if (!ROLES.includes(role as Role)) {
      throw invalidInput(`role must be one of: ${ROLES.join(', ')}`);
    }

    const passwordHash = await argon2.hash(password, { type: argon2.argon2id });
    const user = await this.store.createUser(email, passwordHash, role as Role);
    if (!user) {
      throw new ProblemError(409, 'email_taken', 'This email is already registered');
    }
    return { id: user.id, email: user.email, role: user.role };
  }

  async login(body: unknown): Promise<Session> {
    const { email, password } = readCredentials(body);
    const user = await this.store.findUserByEmail(email);
    const hash = user?.passwordHash ?? (await this.decoyHash);
    const matches = await argon2.verify(hash, password);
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
