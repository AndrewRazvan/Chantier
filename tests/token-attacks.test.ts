import { createPrivateKey } from 'node:crypto';
import { SignJWT } from 'jose';
import { pino } from 'pino';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import type { AuthService } from '../src/domain/auth-service.js';
import type { BookingService } from '../src/domain/booking-service.js';
import type { ContractorService } from '../src/domain/contractor-service.js';
import type { ProjectService } from '../src/domain/project-service.js';
import type { SlotService } from '../src/domain/slot-service.js';
import { TokenService } from '../src/domain/token-service.js';
import { createApp } from '../src/interface/app.js';
import { requireAuth, requireRole } from '../src/interface/auth.js';
import { errorHandler } from '../src/interface/errors.js';
import express from 'express';
import { AUDIENCE, ISSUER, createTestTokens, generateKeys, testKeys, noRateLimit } from './support.js';

const logger = pino({ level: 'silent' });
const tokens = await createTestTokens();
const app = createApp({
  db: { ping: async () => undefined },
  logger,
  authService: { describeCaller: async (caller: unknown) => caller } as unknown as AuthService,
  tokens,
  contractorService: {} as ContractorService,
  bookingService: {} as BookingService,
  projectService: {} as ProjectService,
  slotService: {} as SlotService,
  rateLimiter: noRateLimit,
});

const USER_ID = '11111111-1111-4111-8111-111111111111';
const signingKey = createPrivateKey(testKeys.privateKey);
const kid = tokens.jwks.keys[0]!.kid!;
const b64 = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');

function claims(overrides: { aud?: string; iss?: string; exp?: string; role?: string } = {}) {
  return new SignJWT({ role: overrides.role ?? 'homeowner' })
    .setProtectedHeader({ alg: 'RS256', kid })
    .setSubject(USER_ID)
    .setIssuer(overrides.iss ?? ISSUER)
    .setAudience(overrides.aud ?? AUDIENCE)
    .setExpirationTime(overrides.exp ?? '5m');
}

const me = (token: string) => request(app).get('/v1/me').set('Authorization', `Bearer ${token}`);

async function expectRejected(token: string) {
  const res = await me(token);
  expect(res.status).toBe(401);
  expect(res.type).toBe('application/problem+json');
  expect(res.body.code).toBe('invalid_token');
  expect(res.headers['www-authenticate']).toBe('Bearer');
}

describe('access token verification', () => {
  it('accepts a token the service issued', async () => {
    const token = await tokens.issueAccessToken({ id: USER_ID, role: 'contractor' });
    const res = await me(token);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ id: USER_ID, role: 'contractor' });
  });

  it('rejects a missing token', async () => {
    expect((await request(app).get('/v1/me')).status).toBe(401);
  });

  it('rejects a non-Bearer scheme', async () => {
    const token = await tokens.issueAccessToken({ id: USER_ID, role: 'homeowner' });
    const res = await request(app).get('/v1/me').set('Authorization', `Basic ${token}`);
    expect(res.status).toBe(401);
  });

  it('rejects garbage', () => expectRejected('not.a.jwt'));

  it('rejects alg none', () => {
    const payload = {
      sub: USER_ID,
      role: 'homeowner',
      iss: ISSUER,
      aud: AUDIENCE,
      exp: Math.floor(Date.now() / 1000) + 300,
    };
    return expectRejected(`${b64({ alg: 'none', kid })}.${b64(payload)}.`);
  });

  it('rejects HS256 signed with the public key (algorithm confusion)', async () => {
    const forged = await new SignJWT({ role: 'homeowner' })
      .setProtectedHeader({ alg: 'HS256', kid })
      .setSubject(USER_ID)
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setExpirationTime('5m')
      .sign(new TextEncoder().encode(testKeys.publicKey));
    await expectRejected(forged);
  });

  it('rejects an edited payload with the old signature', async () => {
    const token = await tokens.issueAccessToken({ id: USER_ID, role: 'homeowner' });
    const [header, payload, signature] = token.split('.') as [string, string, string];
    const edited = JSON.parse(Buffer.from(payload, 'base64url').toString());
    edited.role = 'contractor';
    await expectRejected(`${header}.${b64(edited)}.${signature}`);
  });

  it('rejects a token signed by another key', async () => {
    const forged = await claims().sign(createPrivateKey(generateKeys().privateKey));
    await expectRejected(forged);
  });

  it('rejects the wrong audience (confused deputy)', async () => {
    await expectRejected(await claims({ aud: 'another-service' }).sign(signingKey));
  });

  it('rejects the wrong issuer', async () => {
    await expectRejected(await claims({ iss: 'someone-else' }).sign(signingKey));
  });

  it('rejects an expired token', async () => {
    await expectRejected(await claims({ exp: '-1m' }).sign(signingKey));
  });

  it('rejects a token without an expiry', async () => {
    const token = await new SignJWT({ role: 'homeowner' })
      .setProtectedHeader({ alg: 'RS256', kid })
      .setSubject(USER_ID)
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .sign(signingKey);
    await expectRejected(token);
  });

  it('rejects a role that does not exist', async () => {
    await expectRejected(await claims({ role: 'admin' }).sign(signingKey));
  });
});

describe('key publication and rotation', () => {
  it('publishes the public key with a kid and no private material', async () => {
    const res = await request(app).get('/.well-known/jwks.json');
    expect(res.status).toBe(200);
    expect(res.body.keys[0].kid).toBe(kid);
    expect(res.text).not.toMatch(/"(d|p|q|dp|dq|qi)":/);
  });

  it('still accepts tokens from the retired key during a rotation', async () => {
    const next = generateKeys();
    const rotated = await TokenService.create({
      privateKeyPem: next.privateKey,
      retiredPublicKeyPem: testKeys.publicKey,
      issuer: ISSUER,
      audience: AUDIENCE,
    });
    const oldToken = await tokens.issueAccessToken({ id: USER_ID, role: 'homeowner' });
    await expect(rotated.verifyAccessToken(oldToken)).resolves.toMatchObject({ id: USER_ID });
    expect(rotated.jwks.keys).toHaveLength(2);
  });
});

describe('role checks', () => {
  const roleApp = express();
  roleApp.get(
    '/contractors-only',
    requireAuth(tokens),
    requireRole('contractor'),
    (_req, res) => {
      res.json({ ok: true });
    },
  );
  roleApp.use(errorHandler);

  const call = async (role: 'homeowner' | 'contractor') =>
    request(roleApp)
      .get('/contractors-only')
      .set('Authorization', `Bearer ${await tokens.issueAccessToken({ id: USER_ID, role })}`);

  it('allows the required role', async () => {
    expect((await call('contractor')).status).toBe(200);
  });

  it('refuses another role', async () => {
    const res = await call('homeowner');
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('forbidden');
  });
});
