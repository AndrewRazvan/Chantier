import { randomUUID } from 'node:crypto';
import { pino } from 'pino';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { createDatabase } from '../src/data/db.js';
import { SlotRepository } from '../src/data/slot-repository.js';
import type { AuthService } from '../src/domain/auth-service.js';
import type { BookingService } from '../src/domain/booking-service.js';
import type { ContractorService } from '../src/domain/contractor-service.js';
import type { ProjectService } from '../src/domain/project-service.js';
import { SlotService } from '../src/domain/slot-service.js';
import type { Role } from '../src/domain/token-service.js';
import { createApp } from '../src/interface/app.js';
import { Contract } from './conformance/contract.js';
import { createTestTokens, noRateLimit } from './support.js';

// Needs a migrated Postgres, like the other integration tests.
const url = process.env.TEST_DATABASE_URL;
const EMAIL_DOMAIN = 'slots-test.chantier.invalid';
const HOUR = 60 * 60 * 1000;

describe.skipIf(!url)('slots against Postgres', async () => {
  const db = createDatabase(url ?? '');
  const tokens = await createTestTokens();
  const app = createApp({
    db,
    logger: pino({ level: 'silent' }),
    authService: {} as AuthService,
    tokens,
    contractorService: {} as ContractorService,
    bookingService: {} as BookingService,
    projectService: {} as ProjectService,
    slotService: new SlotService(new SlotRepository(db.pool)),
    rateLimiter: noRateLimit,
  });
  const contract = Contract.load('openapi/openapi.yaml');

  afterAll(async () => {
    await db.pool.query(`DELETE FROM users WHERE email LIKE $1`, [`%@${EMAIL_DOMAIN}`]);
    await db.close();
  });

  async function newUser(role: Role) {
    const { rows } = await db.pool.query<{ id: string }>(
      `INSERT INTO users (email, password_hash, role) VALUES ($1, 'x', $2) RETURNING id`,
      [`${randomUUID()}@${EMAIL_DOMAIN}`, role],
    );
    const id = rows[0]!.id;
    return { id, token: await tokens.issueAccessToken({ id, role }) };
  }

  async function newContractor() {
    const user = await newUser('contractor');
    const { rows } = await db.pool.query<{ id: string }>(
      `INSERT INTO contractors (user_id, company_name, trade, regions)
       VALUES ($1, 'Électricité Test', 'electrical', ARRAY['Laval']) RETURNING id`,
      [user.id],
    );
    return { ...user, contractorId: rows[0]!.id };
  }

  /** A one-hour slot starting `hours` from now, on the hour, so tests do not collide. */
  const window = (hours: number) => {
    const start = new Date(Math.ceil(Date.now() / HOUR) * HOUR + hours * HOUR);
    return { startsAt: start.toISOString(), endsAt: new Date(start.getTime() + HOUR).toISOString() };
  };

  const checked = (method: string, template: string) => (res: request.Response) => {
    expect(contract.check(method, template, res.status, res.headers['content-type'] ?? '', res.body)).toEqual([]);
    return res;
  };

  const publish = (token: string, body: object, key: string = randomUUID()) =>
    request(app)
      .post('/v1/contractors/me/slots')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', key)
      .send(body)
      .then(checked('post', '/v1/contractors/me/slots'));

  const listOpen = (contractorId: string, query: Record<string, string> = {}) =>
    request(app)
      .get(`/v1/contractors/${contractorId}/slots`)
      .query(query)
      .then(checked('get', '/v1/contractors/{contractorId}/slots'));

  const listMine = (token: string) =>
    request(app)
      .get('/v1/contractors/me/slots')
      .set('Authorization', `Bearer ${token}`)
      .then(checked('get', '/v1/contractors/me/slots'));

  const slotCount = async (contractorId: string) =>
    (
      await db.pool.query<{ total: number }>(
        `SELECT count(*)::int AS total FROM slots WHERE contractor_id = $1`,
        [contractorId],
      )
    ).rows[0]!.total;

  it('publishes an open slot on the caller’s own calendar', async () => {
    const contractor = await newContractor();
    const res = await publish(contractor.token, window(24));

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ contractorId: contractor.contractorId, status: 'open', ...window(24) });
  });

  it('ignores a contractorId sent in the body', async () => {
    const contractor = await newContractor();
    const victim = await newContractor();
    const res = await publish(contractor.token, { ...window(24), contractorId: victim.contractorId });

    expect(res.body.contractorId).toBe(contractor.contractorId);
    expect(await slotCount(victim.contractorId)).toBe(0);
  });

  it('replays a retried publish instead of creating a second slot', async () => {
    const contractor = await newContractor();
    const key = randomUUID();
    const first = await publish(contractor.token, window(24), key);
    const retry = await publish(contractor.token, window(24), key);

    expect(retry.status).toBe(201);
    expect(retry.headers['idempotency-replayed']).toBe('true');
    expect(retry.body).toEqual(first.body);
    expect(await slotCount(contractor.contractorId)).toBe(1);
  });

  it('publishes once when the same request arrives many times at once', async () => {
    const contractor = await newContractor();
    const key = randomUUID();
    const replies = await Promise.all(
      Array.from({ length: 8 }, () => publish(contractor.token, window(24), key)),
    );

    expect(replies.map((r) => r.status)).toEqual(Array(8).fill(201));
    expect(new Set(replies.map((r) => r.body.id)).size).toBe(1);
    expect(await slotCount(contractor.contractorId)).toBe(1);
  });

  it('allows one slot per start time when different keys race', async () => {
    const contractor = await newContractor();
    const replies = await Promise.all(
      Array.from({ length: 10 }, () => publish(contractor.token, window(24))),
    );

    const statuses = replies.map((r) => r.status).sort();
    expect(statuses).toEqual([201, ...Array(9).fill(409)]);
    expect(replies.filter((r) => r.status === 409).every((r) => r.body.code === 'slot_exists')).toBe(true);
    expect(await slotCount(contractor.contractorId)).toBe(1);
  });

  it('refuses a key reused with a different body', async () => {
    const contractor = await newContractor();
    const key = randomUUID();
    await publish(contractor.token, window(24), key);
    const res = await publish(contractor.token, window(25), key);

    expect(res.status).toBe(409);
    expect(res.body.code).toBe('idempotency_key_reused');
  });

  it('keeps one caller’s keys apart from another’s', async () => {
    const first = await newContractor();
    const second = await newContractor();
    const key = randomUUID();
    await publish(first.token, window(24), key);

    expect((await publish(second.token, window(24), key)).status).toBe(201);
  });

  it('lets a failed request be retried with the same key', async () => {
    const contractor = await newContractor();
    const key = randomUUID();
    await publish(contractor.token, window(24));
    expect((await publish(contractor.token, window(24), key)).status).toBe(409);

    expect((await publish(contractor.token, window(26), key)).status).toBe(201);
  });

  it('refuses homeowners, a past slot and a missing key', async () => {
    const contractor = await newContractor();
    const homeowner = await newUser('homeowner');
    expect((await publish(homeowner.token, window(24))).status).toBe(403);
    expect((await publish(contractor.token, window(-3))).status).toBe(422);

    const res = await request(app)
      .post('/v1/contractors/me/slots')
      .set('Authorization', `Bearer ${contractor.token}`)
      .send(window(24));
    expect(res.status).toBe(422);
  });

  it('shows the public only open slots, in start order', async () => {
    const contractor = await newContractor();
    const later = await publish(contractor.token, window(48));
    const sooner = await publish(contractor.token, window(24));
    const held = await publish(contractor.token, window(30));
    await db.pool.query(`UPDATE slots SET status = 'held' WHERE id = $1`, [held.body.id]);

    const res = await listOpen(contractor.contractorId);
    expect(res.status).toBe(200);
    expect(res.body.slots.map((s: { id: string }) => s.id)).toEqual([sooner.body.id, later.body.id]);
  });

  it('filters by start time within the range', async () => {
    const contractor = await newContractor();
    await publish(contractor.token, window(24));
    const inRange = await publish(contractor.token, window(72));

    const res = await listOpen(contractor.contractorId, {
      from: new Date(Date.now() + 48 * HOUR).toISOString(),
    });
    expect(res.body.slots.map((s: { id: string }) => s.id)).toEqual([inRange.body.id]);
  });

  it('tells an unknown contractor from one with no open slots', async () => {
    const contractor = await newContractor();
    expect((await listOpen(contractor.contractorId)).body).toEqual({ slots: [] });
    expect((await listOpen(randomUUID())).status).toBe(404);
  });

  it('shows a contractor their own slots in every status, and nobody else’s', async () => {
    const contractor = await newContractor();
    const other = await newContractor();
    const open = await publish(contractor.token, window(24));
    const held = await publish(contractor.token, window(30));
    await db.pool.query(`UPDATE slots SET status = 'held' WHERE id = $1`, [held.body.id]);
    await publish(other.token, window(24));

    const res = await listMine(contractor.token);
    expect(res.body.slots.map((s: { id: string; status: string }) => [s.id, s.status])).toEqual([
      [open.body.id, 'open'],
      [held.body.id, 'held'],
    ]);
  });

  it('refuses "my slots" to homeowners and anonymous callers', async () => {
    const homeowner = await newUser('homeowner');
    expect((await listMine(homeowner.token)).status).toBe(403);
    expect(
      (await request(app).get('/v1/contractors/me/slots').then(checked('get', '/v1/contractors/me/slots')))
        .status,
    ).toBe(401);
  });
});
