import { randomUUID } from 'node:crypto';
import { pino } from 'pino';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { AuthRepository } from '../src/data/auth-repository.js';
import { createDatabase } from '../src/data/db.js';
import { AuthService } from '../src/domain/auth-service.js';
import type { BookingService } from '../src/domain/booking-service.js';
import type { ContractorService } from '../src/domain/contractor-service.js';
import type { ProjectService } from '../src/domain/project-service.js';
import type { SlotService } from '../src/domain/slot-service.js';
import { createApp } from '../src/interface/app.js';
import { createTestTokens, noRateLimit } from './support.js';

// Needs a migrated Postgres. Example:
// TEST_DATABASE_URL=postgres://chantier:change-me-locally@localhost:5433/chantier npm test
const url = process.env.TEST_DATABASE_URL;
const EMAIL_DOMAIN = 'auth-test.chantier.invalid';
const PASSWORD = 'correct horse battery';

describe.skipIf(!url)('auth against Postgres', async () => {
  const db = createDatabase(url ?? '');
  const tokens = await createTestTokens();
  const app = createApp({
    db,
    logger: pino({ level: 'silent' }),
    authService: new AuthService(new AuthRepository(db.pool), tokens),
    tokens,
    contractorService: {} as ContractorService,
    bookingService: {} as BookingService,
    projectService: {} as ProjectService,
    slotService: {} as SlotService,
    rateLimiter: noRateLimit,
  });

  afterAll(async () => {
    await db.pool.query(`DELETE FROM users WHERE email LIKE $1`, [`%@${EMAIL_DOMAIN}`]);
    await db.close();
  });

  const newEmail = () => `${randomUUID()}@${EMAIL_DOMAIN}`;
  const register = (email: string, body: object = {}) =>
    request(app)
      .post('/v1/auth/register')
      .send({ email, password: PASSWORD, role: 'homeowner', ...body });
  const login = (email: string, password = PASSWORD) =>
    request(app).post('/v1/auth/login').send({ email, password });
  const refresh = (refreshToken: string) =>
    request(app).post('/v1/auth/refresh').send({ refreshToken });

  async function signedIn() {
    const email = newEmail();
    await register(email).expect(201);
    return (await login(email).expect(200)).body as { accessToken: string; refreshToken: string };
  }

  it('registers, logs in and identifies the caller', async () => {
    const email = newEmail();
    const contractor = { companyName: 'Plomberie Test', trade: 'plumbing', regions: ['Laval'] };
    const created = await register(email, { role: 'contractor', contractor });
    expect(created.status).toBe(201);
    expect(created.body).toEqual({ id: expect.any(String), email, role: 'contractor' });

    const session = await login(email);
    expect(session.status).toBe(200);
    expect(session.headers['cache-control']).toBe('no-store');

    const me = await request(app)
      .get('/v1/me')
      .set('Authorization', `Bearer ${session.body.accessToken}`);
    // Registered without languages, as a 0.2.0 client would: the profile says none.
    expect(me.body).toEqual({
      id: created.body.id,
      role: 'contractor',
      contractor: { ...contractor, languages: [], trades: [contractor.trade] },
    });
  });

  it('stores the languages a contractor registers with (0.3.0), without duplicates', async () => {
    const email = newEmail();
    const contractor = { companyName: 'Électricité Test', trade: 'electrical', regions: ['Laval'] };
    await register(email, { role: 'contractor', contractor: { ...contractor, languages: ['fr', 'en', 'fr'] } }).expect(201);
    const session = await login(email).expect(200);
    const me = await request(app).get('/v1/me').set('Authorization', `Bearer ${session.body.accessToken}`);
    expect(me.body.contractor).toEqual({ ...contractor, languages: ['fr', 'en'], trades: ['electrical'] });
  });

  it('stores several trades at registration, main trade first (0.4.0)', async () => {
    const email = newEmail();
    const contractor = { companyName: 'Rénovation Test', trade: 'drywall', regions: ['Laval'] };
    await register(email, { role: 'contractor', contractor: { ...contractor, trades: ['painting', 'drywall'] } }).expect(201);
    const session = await login(email).expect(200);
    const me = await request(app).get('/v1/me').set('Authorization', `Bearer ${session.body.accessToken}`);
    expect(me.body.contractor).toMatchObject({ trade: 'drywall', trades: ['drywall', 'painting'] });
  });

  it('gives homeowners no contractor profile', async () => {
    const { accessToken } = await signedIn();
    const me = await request(app).get('/v1/me').set('Authorization', `Bearer ${accessToken}`);
    expect(me.body.contractor).toBeNull();
  });

  describe('contractor profile', () => {
    const valid = { companyName: 'Peinture Test', trade: 'painting', regions: ['Laval'] };

    it.each([
      ['no profile', undefined],
      ['blank company', { ...valid, companyName: '   ' }],
      ['unknown trade', { ...valid, trade: 'astrology' }],
      ['no regions', { ...valid, regions: [] }],
      ['unknown region', { ...valid, regions: ['Atlantis'] }],
      ['regions not a list', { ...valid, regions: 'Laval' }],
      ['languages not a list', { ...valid, languages: 'fr' }],
      ['an upper-case language', { ...valid, languages: ['FR'] }],
      ['a three-letter language', { ...valid, languages: ['fra'] }],
      ['too many languages', { ...valid, languages: 'abcdefghijk'.split('').map((c) => `${c}a`) }],
      ['an unknown second trade', { ...valid, trades: ['roofing'] }],
      ['trades not a list', { ...valid, trades: 'painting' }],
    ])('rejects %s and creates no account', async (_name, contractor) => {
      const email = newEmail();
      const res = await register(email, { role: 'contractor', contractor });
      expect(res.status).toBe(422);
      await login(email).expect(401);
    });

    it('removes duplicate regions', async () => {
      const email = newEmail();
      const contractor = { ...valid, regions: ['Laval', 'Laval'] };
      const created = await register(email, { role: 'contractor', contractor }).expect(201);
      const { rows } = await db.pool.query(`SELECT regions FROM contractors WHERE user_id = $1`, [
        created.body.id,
      ]);
      expect(rows[0].regions).toEqual(['Laval']);
    });

    it('leaves no second profile when the email is already taken', async () => {
      const email = newEmail();
      await register(email, { role: 'contractor', contractor: valid }).expect(201);
      await register(email, { role: 'contractor', contractor: valid }).expect(409);
      const { rows } = await db.pool.query(
        `SELECT count(*)::int AS total FROM contractors c
         JOIN users u ON u.id = c.user_id WHERE u.email = $1`,
        [email],
      );
      expect(rows[0].total).toBe(1);
    });
  });

  it('stores an Argon2id hash and never returns it', async () => {
    const email = newEmail();
    const created = await register(email);
    const { rows } = await db.pool.query(`SELECT password_hash FROM users WHERE email = $1`, [
      email,
    ]);
    expect(rows[0].password_hash).toMatch(/^\$argon2id\$/);
    expect(created.text).not.toContain('argon2');
  });

  it('treats email case as the same account', async () => {
    const email = newEmail();
    await register(email).expect(201);
    const res = await register(email.toUpperCase());
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('email_taken');
    await login(email.toUpperCase()).expect(200);
  });

  it('allows only one account when the same email registers twice at once', async () => {
    const email = newEmail();
    const results = await Promise.all([register(email), register(email)]);
    expect(results.map((res) => res.status).sort()).toEqual([201, 409]);
  });

  it('gives the same answer for a wrong password and an unknown email', async () => {
    const email = newEmail();
    await register(email).expect(201);
    const wrong = await login(email, 'wrong password here');
    const unknown = await login(newEmail());
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect({ ...wrong.body, correlationId: '' }).toEqual({ ...unknown.body, correlationId: '' });
  });

  it.each([
    ['bad email', { email: 'nope' }],
    ['short password', { password: 'short' }],
    ['long password', { password: 'x'.repeat(129) }],
    ['admin role', { role: 'admin' }],
    ['non-string email', { email: { $ne: null } }],
  ])('rejects %s', async (_name, body) => {
    const res = await register(newEmail(), body);
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('validation_error');
  });

  it('rejects an empty body', async () => {
    expect((await request(app).post('/v1/auth/login')).status).toBe(422);
  });

  it('issues a new refresh token and spends the old one', async () => {
    const first = await signedIn();
    const second = await refresh(first.refreshToken);
    expect(second.status).toBe(200);
    expect(second.body.refreshToken).not.toBe(first.refreshToken);
    expect((await refresh(first.refreshToken)).status).toBe(401);
  });

  it('ends the whole session when a spent token is replayed', async () => {
    const first = await signedIn();
    const second = await refresh(first.refreshToken).expect(200);
    await refresh(first.refreshToken).expect(401);
    const res = await refresh(second.body.refreshToken);
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('invalid_refresh_token');
  });

  it('lets only one of many simultaneous refreshes succeed', async () => {
    const { refreshToken } = await signedIn();
    const results = await Promise.all(Array.from({ length: 10 }, () => refresh(refreshToken)));
    expect(results.filter((res) => res.status === 200)).toHaveLength(1);
    expect(results.filter((res) => res.status === 401)).toHaveLength(9);
  });

  it('rejects an expired refresh token', async () => {
    const { refreshToken } = await signedIn();
    await db.pool.query(
      `UPDATE refresh_tokens SET expires_at = now() - interval '1 second'
       WHERE token_hash = encode(sha256($1::bytea), 'hex')`,
      [refreshToken],
    );
    expect((await refresh(refreshToken)).status).toBe(401);
  });

  it('stores only a hash of the refresh token', async () => {
    const { refreshToken } = await signedIn();
    const { rowCount } = await db.pool.query(
      `SELECT 1 FROM refresh_tokens WHERE token_hash = $1`,
      [refreshToken],
    );
    expect(rowCount).toBe(0);
  });
});
