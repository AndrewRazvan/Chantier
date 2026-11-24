import { pino } from 'pino';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import type { AuthService } from '../src/domain/auth-service.js';
import type { BookingService } from '../src/domain/booking-service.js';
import type { ContractorService } from '../src/domain/contractor-service.js';
import type { ProjectService } from '../src/domain/project-service.js';
import type { SlotService } from '../src/domain/slot-service.js';
import { createApp } from '../src/interface/app.js';
import { errorHandler } from '../src/interface/errors.js';
import { createTestTokens, noRateLimit } from './support.js';

const logger = pino({ level: 'silent' });
const healthyDb = { ping: async () => undefined };
const auth = {
  authService: {} as AuthService,
  tokens: await createTestTokens(),
  contractorService: {} as ContractorService,
  bookingService: {} as BookingService,
  projectService: {} as ProjectService,
  slotService: {} as SlotService,
  rateLimiter: noRateLimit,
};
const app = createApp({ db: healthyDb, logger, ...auth });

describe('health checks', () => {
  it('reports liveness', async () => {
    const res = await request(app).get('/healthz');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });

  it('reports ready when the database responds', async () => {
    expect((await request(app).get('/readyz')).status).toBe(200);
  });

  it('reports 503 and hides the cause when the database is down', async () => {
    const failing = createApp({
      db: { ping: () => Promise.reject(new Error('password authentication failed')) },
      logger,
      ...auth,
    });
    const res = await request(failing).get('/readyz');
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('not_ready');
    expect(res.text).not.toContain('password');
  });

  it('stays alive when the database is down', async () => {
    const failing = createApp({
      db: { ping: () => Promise.reject(new Error('down')) },
      logger,
      ...auth,
    });
    expect((await request(failing).get('/healthz')).status).toBe(200);
  });
});

describe('correlation id', () => {
  it('generates one when the caller sends none', async () => {
    const res = await request(app).get('/healthz');
    expect(res.headers['x-correlation-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('echoes a safe caller-supplied id', async () => {
    const res = await request(app).get('/healthz').set('X-Correlation-Id', 'abc-123');
    expect(res.headers['x-correlation-id']).toBe('abc-123');
  });

  it('replaces an unsafe caller-supplied id', async () => {
    const res = await request(app).get('/healthz').set('X-Correlation-Id', 'bad id {"a":1}');
    expect(res.headers['x-correlation-id']).not.toContain('bad');
  });
});

describe('error model', () => {
  it('returns problem+json for unknown routes', async () => {
    const res = await request(app).get('/nope');
    expect(res.status).toBe(404);
    expect(res.type).toBe('application/problem+json');
    expect(res.body.code).toBe('not_found');
    expect(res.body.correlationId).toBe(res.headers['x-correlation-id']);
  });

  it('returns 400 for malformed JSON without a stack trace', async () => {
    const res = await request(app)
      .post('/nope')
      .set('Content-Type', 'application/json')
      .send('{"broken":');
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('malformed_json');
    expect(res.text).not.toMatch(/SyntaxError|at .*\.js/);
  });

  it('returns 413 for an oversized body', async () => {
    const res = await request(app)
      .post('/nope')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ data: 'x'.repeat(200_000) }));
    expect(res.status).toBe(413);
    expect(res.body.code).toBe('payload_too_large');
  });

  it('hides unexpected errors from the caller', () => {
    let status = 0;
    let body: unknown;
    const res = {
      headersSent: false,
      locals: { correlationId: 'id', log: logger },
      status(code: number) {
        status = code;
        return this;
      },
      type() {
        return this;
      },
      json(payload: unknown) {
        body = payload;
        return this;
      },
    };

    errorHandler(new Error('secret database detail'), {} as never, res as never, () => undefined);

    expect(status).toBe(500);
    expect(JSON.stringify(body)).not.toContain('secret');
  });
});

describe('published contract', () => {
  it('is served as JSON', async () => {
    const res = await request(app).get('/openapi.json');
    expect(res.status).toBe(200);
    expect(res.body.openapi).toBe('3.1.0');
  });
});
