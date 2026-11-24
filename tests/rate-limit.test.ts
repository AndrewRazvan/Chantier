import { pino } from 'pino';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import type { AuthService } from '../src/domain/auth-service.js';
import type { BookingService } from '../src/domain/booking-service.js';
import type { ContractorService } from '../src/domain/contractor-service.js';
import type { ProjectService } from '../src/domain/project-service.js';
import type { RateLimitDecision, RateLimitedOperation } from '../src/domain/rate-limiter.js';
import type { SlotService } from '../src/domain/slot-service.js';
import type { Caller } from '../src/domain/token-service.js';
import { createApp } from '../src/interface/app.js';
import { Contract } from './conformance/contract.js';
import { createTestTokens } from './support.js';

const contract = Contract.load('openapi/openapi.yaml');
const tokens = await createTestTokens();
const homeowner = { id: '00000000-0000-4000-8000-000000000001', role: 'homeowner' as const };
const token = await tokens.issueAccessToken(homeowner);

/** An app whose limiter gives `decision` and whose services record that they ran. */
function appWith(decision: RateLimitDecision) {
  const taken: { caller: Caller; operation: RateLimitedOperation }[] = [];
  const reached: string[] = [];
  const app = createApp({
    db: { ping: async () => undefined },
    logger: pino({ level: 'silent' }),
    authService: {} as AuthService,
    tokens,
    contractorService: {} as ContractorService,
    bookingService: {
      create: async () => {
        reached.push('booking');
        throw new Error('stop here');
      },
    } as unknown as BookingService,
    projectService: {
      create: async () => {
        reached.push('project');
        throw new Error('stop here');
      },
      list: async () => {
        reached.push('list');
        return [];
      },
    } as unknown as ProjectService,
    slotService: {} as SlotService,
    rateLimiter: {
      take: async (caller, operation) => {
        taken.push({ caller, operation });
        return decision;
      },
    },
  });
  return { app, taken, reached };
}

const refused = { allowed: false, retryAfterSeconds: 7 } as const;

describe('rate limiting over HTTP', () => {
  it.each([
    ['/v1/projects', 'create_project'],
    ['/v1/bookings', 'create_booking'],
  ] as const)('POST %s spends from the caller’s %s bucket', async (path, operation) => {
    const { app, taken } = appWith({ allowed: true });
    await request(app).post(path).set('Authorization', `Bearer ${token}`).send({});
    expect(taken).toEqual([{ caller: homeowner, operation }]);
  });

  it.each(['/v1/projects', '/v1/bookings'])(
    'POST %s answers 429 rate_limited with Retry-After and never reaches the service',
    async (path) => {
      const { app, reached } = appWith(refused);
      const res = await request(app).post(path).set('Authorization', `Bearer ${token}`).send({});
      expect(res.status).toBe(429);
      expect(res.headers['retry-after']).toBe('7');
      expect(res.body.code).toBe('rate_limited');
      expect(contract.check('post', path, res.status, res.headers['content-type'] ?? '', res.body)).toEqual([]);
      expect(reached).toEqual([]);
    },
  );

  it('checks the token first, so an anonymous request spends nothing', async () => {
    const { app, taken } = appWith(refused);
    expect((await request(app).post('/v1/bookings').send({})).status).toBe(401);
    expect(taken).toEqual([]);
  });

  it('leaves reads alone', async () => {
    const { app, taken } = appWith(refused);
    const res = await request(app).get('/v1/projects').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(taken).toEqual([]);
  });
});
