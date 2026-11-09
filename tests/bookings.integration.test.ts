import { randomUUID } from 'node:crypto';
import { pino } from 'pino';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { BookingRepository } from '../src/data/booking-repository.js';
import { createDatabase } from '../src/data/db.js';
import type { AuthService } from '../src/domain/auth-service.js';
import { BookingService } from '../src/domain/booking-service.js';
import type { ContractorService } from '../src/domain/contractor-service.js';
import type { Role } from '../src/domain/token-service.js';
import { createApp } from '../src/interface/app.js';
import { createTestTokens } from './support.js';

// Needs a migrated Postgres, like the other integration tests.
const url = process.env.TEST_DATABASE_URL;
const EMAIL_DOMAIN = 'bookings-test.chantier.invalid';
const HOUR = 60 * 60 * 1000;

describe.skipIf(!url)('bookings against Postgres', async () => {
  const db = createDatabase(url ?? '');
  const tokens = await createTestTokens();
  const app = createApp({
    db,
    logger: pino({ level: 'silent' }),
    authService: {} as AuthService,
    tokens,
    contractorService: {} as ContractorService,
    bookingService: new BookingService(new BookingRepository(db.pool)),
  });

  afterAll(async () => {
    await db.pool.query(`DELETE FROM users WHERE email LIKE $1`, [`%@${EMAIL_DOMAIN}`]);
    await db.close();
  });

  const one = async <T = { id: string }>(sql: string, params: unknown[]) =>
    (await db.pool.query(sql, params)).rows[0] as T;

  async function newUser(role: Role) {
    const { id } = await one(
      `INSERT INTO users (email, password_hash, role) VALUES ($1, 'x', $2) RETURNING id`,
      [`${randomUUID()}@${EMAIL_DOMAIN}`, role],
    );
    return { id, token: await tokens.issueAccessToken({ id, role }) };
  }

  async function newContractor(trade = 'electrical') {
    const user = await newUser('contractor');
    const { id } = await one(
      `INSERT INTO contractors (user_id, company_name, trade, regions)
       VALUES ($1, 'Électricité Test', $2, ARRAY['Laval']) RETURNING id`,
      [user.id, trade],
    );
    return { ...user, contractorId: id };
  }

  async function newProject(ownerId: string, trade = 'electrical') {
    const project = await one(
      `INSERT INTO projects (owner_id, description, region, address)
       VALUES ($1, 'Redo the kitchen', 'Laval', '1 rue Test') RETURNING id`,
      [ownerId],
    );
    const task = await one(
      `INSERT INTO tasks (project_id, position, title, trade)
       VALUES ($1, 1, 'Electrical rough-in', $2) RETURNING id`,
      [project.id, trade],
    );
    return { projectId: project.id, taskId: task.id };
  }

  async function newSlot(contractorId: string, startsInHours = 48) {
    const startsAt = new Date(Date.now() + startsInHours * HOUR);
    const { id } = await one(
      `INSERT INTO slots (contractor_id, starts_at, ends_at)
       VALUES ($1, $2, $2::timestamptz + interval '1 hour') RETURNING id`,
      [contractorId, startsAt],
    );
    return id;
  }

  /** One homeowner with an electrical task, and one electrician with an open slot. */
  async function scene() {
    const homeowner = await newUser('homeowner');
    const contractor = await newContractor();
    const { projectId, taskId } = await newProject(homeowner.id);
    const slotId = await newSlot(contractor.contractorId);
    return { homeowner, contractor, slotId, body: { slotId, projectId, taskId } };
  }

  const book = (token: string, body: object, key: string = randomUUID()) =>
    request(app)
      .post('/v1/bookings')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', key)
      .send(body);

  const slotStatus = async (slotId: string) =>
    (await one<{ status: string }>(`SELECT status FROM slots WHERE id = $1`, [slotId])).status;

  const liveBookings = async (slotId: string) =>
    (
      await one<{ total: number }>(
        `SELECT count(*)::int AS total FROM bookings
         WHERE slot_id = $1 AND status IN ('pending_confirmation', 'confirmed')`,
        [slotId],
      )
    ).total;

  // The HTTP race below would still pass if the claim were broken, because the partial
  // unique index refuses the second booking. This checks the claim on its own.
  it('lets only one of 50 simultaneous transactions hold a slot, without the index', async () => {
    const contractor = await newContractor();
    const slotId = await newSlot(contractor.contractorId);
    const repository = new BookingRepository(db.pool);
    const claims = await Promise.all(
      Array.from({ length: 50 }, () =>
        repository.transaction(async (tx) => {
          const held = await tx.holdSlot(slotId);
          await new Promise((resolve) => setTimeout(resolve, 20));
          return held;
        }),
      ),
    );
    expect(claims.filter(Boolean)).toHaveLength(1);
  });

  describe('POST /v1/bookings', () => {
    it('holds the slot and returns the booking', async () => {
      const { homeowner, contractor, slotId, body } = await scene();
      const res = await book(homeowner.token, { ...body, note: 'Back door' });

      expect(res.status).toBe(201);
      expect(res.headers.location).toBe(`/v1/bookings/${res.body.id}`);
      expect(res.headers['idempotency-replayed']).toBeUndefined();
      expect(res.body).toMatchObject({
        status: 'pending_confirmation',
        note: 'Back door',
        slot: { id: slotId },
        contractor: { id: contractor.contractorId, name: 'Électricité Test', trade: 'electrical' },
        project: { id: body.projectId, region: 'Laval', address: '1 rue Test' },
        task: { id: body.taskId, title: 'Electrical rough-in', trade: 'electrical' },
      });
      const hold = Date.parse(res.body.holdExpiresAt) - Date.now();
      expect(hold).toBeGreaterThan(24 * HOUR - 60_000);
      expect(hold).toBeLessThanOrEqual(24 * HOUR);
      expect(await slotStatus(slotId)).toBe('held');
    });

    it('ends the hold when the slot starts if that comes first', async () => {
      const homeowner = await newUser('homeowner');
      const contractor = await newContractor();
      const slotId = await newSlot(contractor.contractorId, 2);
      const res = await book(homeowner.token, { slotId, ...(await newProject(homeowner.id)) });
      expect(res.status).toBe(201);
      expect(res.body.holdExpiresAt).toBe(res.body.slot.startsAt);
    });

    it('lets exactly one of 50 simultaneous homeowners hold a slot', async () => {
      const contractor = await newContractor();
      const slotId = await newSlot(contractor.contractorId);
      const homeowners = await Promise.all(
        Array.from({ length: 50 }, async () => {
          const homeowner = await newUser('homeowner');
          return { token: homeowner.token, body: { slotId, ...(await newProject(homeowner.id)) } };
        }),
      );

      const results = await Promise.all(homeowners.map((h) => book(h.token, h.body)));

      expect(results.filter((res) => res.status === 201)).toHaveLength(1);
      const losers = results.filter((res) => res.status === 409);
      expect(losers).toHaveLength(49);
      expect(losers.every((res) => res.body.code === 'slot_unavailable')).toBe(true);
      expect(await liveBookings(slotId)).toBe(1);
      expect(await slotStatus(slotId)).toBe('held');
    });

    it('replays a retried request instead of booking twice', async () => {
      const { homeowner, slotId, body } = await scene();
      const key = randomUUID();
      const first = await book(homeowner.token, body, key);
      const retry = await book(homeowner.token, body, key);

      expect(first.status).toBe(201);
      expect(retry.status).toBe(201);
      expect(retry.headers['idempotency-replayed']).toBe('true');
      expect(retry.headers.location).toBe(first.headers.location);
      expect(retry.body).toEqual(first.body);
      expect(await liveBookings(slotId)).toBe(1);
    });

    it('gives eight simultaneous identical clicks one booking', async () => {
      const { homeowner, slotId, body } = await scene();
      const key = randomUUID();
      const clicks = await Promise.all(Array.from({ length: 8 }, () => book(homeowner.token, body, key)));

      expect(clicks.map((res) => res.status)).toEqual(Array(8).fill(201));
      expect(new Set(clicks.map((res) => res.body.id)).size).toBe(1);
      expect(clicks.filter((res) => res.headers['idempotency-replayed'] === 'true')).toHaveLength(7);
      expect(await liveBookings(slotId)).toBe(1);
    });

    it('matches a retry by content, not by JSON key order', async () => {
      const { homeowner, body } = await scene();
      const key = randomUUID();
      await book(homeowner.token, body, key).expect(201);
      const reordered = { taskId: body.taskId.toUpperCase(), projectId: body.projectId, slotId: body.slotId };
      const retry = await book(homeowner.token, reordered, key);
      expect(retry.status).toBe(201);
      expect(retry.headers['idempotency-replayed']).toBe('true');
    });

    it('refuses a key reused for a different request', async () => {
      const { homeowner, body } = await scene();
      const key = randomUUID();
      await book(homeowner.token, body, key).expect(201);
      const res = await book(homeowner.token, { ...body, note: 'changed my mind' }, key);
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('idempotency_key_reused');
    });

    it('scopes keys to the caller', async () => {
      const first = await scene();
      const second = await scene();
      const key = randomUUID();
      await book(first.homeowner.token, first.body, key).expect(201);
      const res = await book(second.homeowner.token, second.body, key);
      expect(res.status).toBe(201);
      expect(res.headers['idempotency-replayed']).toBeUndefined();
    });

    it('does not store a failure, so the same key can be retried later', async () => {
      const { homeowner, slotId, body } = await scene();
      const first = await book(homeowner.token, body).expect(201);

      const rival = await newUser('homeowner');
      const rivalBody = { slotId, ...(await newProject(rival.id)) };
      const key = randomUUID();
      const refused = await book(rival.token, rivalBody, key);
      expect(refused.status).toBe(409);
      expect(refused.body.code).toBe('slot_unavailable');

      await db.pool.query(`UPDATE bookings SET status = 'declined' WHERE id = $1`, [first.body.id]);
      await db.pool.query(`UPDATE slots SET status = 'open' WHERE id = $1`, [slotId]);
      const retried = await book(rival.token, rivalBody, key);
      expect(retried.status).toBe(201);
      expect(retried.headers['idempotency-replayed']).toBeUndefined();
    });

    it("answers 404 for another homeowner's project and leaves the slot open", async () => {
      const { slotId, body } = await scene();
      const attacker = await newUser('homeowner');
      const res = await book(attacker.token, body);
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('not_found');
      expect(await slotStatus(slotId)).toBe('open');
    });

    it('answers 404 for a slot that does not exist', async () => {
      const { homeowner, body } = await scene();
      const res = await book(homeowner.token, { ...body, slotId: randomUUID() });
      expect(res.status).toBe(404);
    });

    it('refuses a task from another project', async () => {
      const { homeowner, body } = await scene();
      const other = await newProject(homeowner.id);
      const res = await book(homeowner.token, { ...body, taskId: other.taskId });
      expect(res.status).toBe(422);
      expect(res.body.detail).toMatch(/not a task of this project/);
    });

    it("refuses a contractor whose trade does not match the task", async () => {
      const { homeowner, body } = await scene();
      const plumber = await newContractor('plumbing');
      const res = await book(homeowner.token, { ...body, slotId: await newSlot(plumber.contractorId) });
      expect(res.status).toBe(422);
      expect(res.body.detail).toMatch(/electrical/);
    });

    it('refuses a slot that has already started', async () => {
      const { homeowner, contractor, body } = await scene();
      const past = await newSlot(contractor.contractorId, -1);
      const res = await book(homeowner.token, { ...body, slotId: past });
      expect(res.status).toBe(422);
      expect(await slotStatus(past)).toBe('open');
    });

    it('refuses a second live booking for the same task and releases the slot', async () => {
      const { homeowner, contractor, body } = await scene();
      await book(homeowner.token, body).expect(201);
      const otherSlot = await newSlot(contractor.contractorId, 72);
      const res = await book(homeowner.token, { ...body, slotId: otherSlot });
      expect(res.status).toBe(422);
      expect(res.body.detail).toMatch(/already has a live booking/);
      expect(await slotStatus(otherSlot)).toBe('open');
    });

    it.each([
      ['no key', undefined],
      ['a short key', 'abc'],
      ['a key with spaces', 'not a valid key'],
    ])('refuses %s', async (_name, key) => {
      const { homeowner, body } = await scene();
      const req = request(app).post('/v1/bookings').set('Authorization', `Bearer ${homeowner.token}`);
      const res = await (key === undefined ? req : req.set('Idempotency-Key', key)).send(body);
      expect(res.status).toBe(422);
      expect(res.body.code).toBe('validation_error');
    });

    it.each([
      ['a malformed slotId', { slotId: 'slt_8Kq2' }],
      ['a numeric projectId', { projectId: 42 }],
      ['a long note', { note: 'x'.repeat(501) }],
      ['a non-string note', { note: ['x'] }],
    ])('refuses %s', async (_name, change) => {
      const { homeowner, body } = await scene();
      const res = await book(homeowner.token, { ...body, ...change });
      expect(res.status).toBe(422);
      expect(res.body.code).toBe('validation_error');
    });

    it('refuses contractors', async () => {
      const { contractor, body } = await scene();
      const res = await book(contractor.token, body);
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('forbidden');
    });

    it('refuses a missing token', async () => {
      const { body } = await scene();
      const res = await request(app).post('/v1/bookings').set('Idempotency-Key', randomUUID()).send(body);
      expect(res.status).toBe(401);
    });
  });

  describe('GET /v1/bookings/{id}', () => {
    async function booked() {
      const s = await scene();
      const res = await book(s.homeowner.token, s.body).expect(201);
      return { ...s, booking: res.body as { id: string } };
    }
    const read = (token: string, id: string) =>
      request(app).get(`/v1/bookings/${id}`).set('Authorization', `Bearer ${token}`);

    it('shows the booking to the homeowner and to the slot owner', async () => {
      const { homeowner, contractor, booking } = await booked();
      expect((await read(homeowner.token, booking.id)).body).toEqual(booking);
      expect((await read(contractor.token, booking.id)).body).toEqual(booking);
    });

    it('answers 404 to another homeowner and another contractor', async () => {
      const { booking } = await booked();
      expect((await read((await newUser('homeowner')).token, booking.id)).status).toBe(404);
      expect((await read((await newContractor()).token, booking.id)).status).toBe(404);
    });

    it('answers 404 for a malformed id', async () => {
      const { homeowner } = await booked();
      const res = await read(homeowner.token, 'bkg_5Hn0');
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('not_found');
    });
  });
});
