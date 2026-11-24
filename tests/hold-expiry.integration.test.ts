import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { BookingRepository } from '../src/data/booking-repository.js';
import { createDatabase } from '../src/data/db.js';
import { HoldExpiryRepository } from '../src/data/hold-expiry-repository.js';
import { NotificationRepository, enqueueSlotHeldNotice } from '../src/data/notification-repository.js';
import { BookingService } from '../src/domain/booking-service.js';
import { HoldExpiryService } from '../src/domain/hold-expiry-service.js';
import { NotificationService, type OutboundMessage } from '../src/domain/notification-service.js';

// Needs a migrated Postgres, like the other integration tests.
const url = process.env.TEST_DATABASE_URL;
const EMAIL_DOMAIN = 'holds-test.chantier.invalid';

const HOLD_ENDS = new Date('2030-05-31T15:00:00Z');
const BEFORE_END = new Date('2030-05-31T14:00:00Z');
const AFTER_END = new Date('2030-05-31T16:00:00Z');

describe.skipIf(!url)('hold expiry against Postgres', () => {
  const db = createDatabase(url ?? '');
  const sweeper = new HoldExpiryService(new HoldExpiryRepository(db.pool));
  const one = async <T = { id: string }>(sql: string, params: unknown[] = []) =>
    (await db.pool.query(sql, params)).rows[0] as T;

  afterAll(async () => {
    await db.pool.query(`DELETE FROM users WHERE email LIKE $1`, [`%@${EMAIL_DOMAIN}`]);
    await db.close();
  });

  const newUser = (role: 'homeowner' | 'contractor') =>
    one(`INSERT INTO users (email, password_hash, role) VALUES ($1, 'x', $2) RETURNING id`, [
      `${randomUUID()}@${EMAIL_DOMAIN}`,
      role,
    ]);

  /** A homeowner holding a contractor's slot until HOLD_ENDS, with the contractor notice queued. */
  async function heldBooking() {
    const homeowner = await newUser('homeowner');
    const contractorUser = await newUser('contractor');
    const contractor = await one(
      `INSERT INTO contractors (user_id, company_name, trade, regions)
       VALUES ($1, 'Plomberie Test', 'plumbing', ARRAY['Laval']) RETURNING id`,
      [contractorUser.id],
    );
    const project = await one(
      `INSERT INTO projects (owner_id, description, region, address)
       VALUES ($1, 'Fix the sink', 'Laval', '1 rue Test') RETURNING id`,
      [homeowner.id],
    );
    const task = await one(
      `INSERT INTO tasks (project_id, position, title, trade)
       VALUES ($1, 1, 'Rough-in', 'plumbing') RETURNING id`,
      [project.id],
    );
    const slot = await one(
      `INSERT INTO slots (contractor_id, starts_at, ends_at, status)
       VALUES ($1, '2030-06-01T15:00:00Z', '2030-06-01T16:00:00Z', 'held') RETURNING id`,
      [contractor.id],
    );
    const booking = await one(
      `INSERT INTO bookings (slot_id, project_id, task_id, homeowner_id, hold_expires_at)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [slot.id, project.id, task.id, homeowner.id, HOLD_ENDS],
    );
    const client = await db.pool.connect();
    try {
      await enqueueSlotHeldNotice(client, booking.id);
    } finally {
      client.release();
    }
    return {
      bookingId: booking.id,
      slotId: slot.id,
      projectId: project.id,
      taskId: task.id,
      homeownerId: homeowner.id,
      contractorUserId: contractorUser.id,
    };
  }

  const bookingStatus = async (id: string) =>
    (await one<{ status: string }>(`SELECT status FROM bookings WHERE id = $1`, [id])).status;
  const slotStatus = async (id: string) =>
    (await one<{ status: string }>(`SELECT status FROM slots WHERE id = $1`, [id])).status;
  const notices = async (bookingId: string) =>
    (
      await db.pool.query<{ kind: string; status: string; idempotency_key: string; last_error: string | null }>(
        `SELECT kind, status, idempotency_key, last_error FROM notification_outbox
         WHERE booking_id = $1 ORDER BY created_at, kind`,
        [bookingId],
      )
    ).rows;

  it('expires a run-out hold, releases the slot, closes the notice and tells the homeowner', async () => {
    const scene = await heldBooking();
    expect(await sweeper.expireDue(10, AFTER_END, [scene.bookingId])).toBe(1);

    expect(await bookingStatus(scene.bookingId)).toBe('expired');
    expect(await slotStatus(scene.slotId)).toBe('open');
    expect(await notices(scene.bookingId)).toEqual([
      expect.objectContaining({ kind: 'slot_held', status: 'dead', last_error: 'hold expired before delivery' }),
      expect.objectContaining({
        kind: 'hold_expired',
        status: 'pending',
        idempotency_key: `hold_expired:${scene.bookingId}`,
      }),
    ]);

    // The worker's next dispatch sends the homeowner's notice.
    const sent: OutboundMessage[] = [];
    const notifier = new NotificationService(new NotificationRepository(db.pool), {
      send: async (message) => {
        sent.push(message);
      },
    });
    await notifier.dispatchDue(5, AFTER_END, scene.bookingId);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.subject).toMatch(/expired/i);
    expect(sent[0]!.to).toMatch(new RegExp(`@${EMAIL_DOMAIN}$`));
    const homeowner = await one<{ email: string }>(`SELECT email FROM users WHERE id = $1`, [scene.homeownerId]);
    expect(sent[0]!.to).toBe(homeowner.email);
  });

  it('leaves a hold that is still live', async () => {
    const scene = await heldBooking();
    expect(await sweeper.expireDue(10, BEFORE_END, [scene.bookingId])).toBe(0);
    expect(await bookingStatus(scene.bookingId)).toBe('pending_confirmation');
    expect(await slotStatus(scene.slotId)).toBe('held');
  });

  it('leaves a booking the contractor already answered', async () => {
    const scene = await heldBooking();
    await db.pool.query(`UPDATE bookings SET status = 'confirmed' WHERE id = $1`, [scene.bookingId]);
    await db.pool.query(`UPDATE slots SET status = 'booked' WHERE id = $1`, [scene.slotId]);
    expect(await sweeper.expireDue(10, AFTER_END, [scene.bookingId])).toBe(0);
    expect(await slotStatus(scene.slotId)).toBe('booked');
  });

  it('lets the homeowner book the released slot again for the same task', async () => {
    const scene = await heldBooking();
    await sweeper.expireDue(10, AFTER_END, [scene.bookingId]);
    const bookings = new BookingService(new BookingRepository(db.pool));
    const { booking } = await bookings.create(
      { id: scene.homeownerId, role: 'homeowner' },
      randomUUID(),
      { slotId: scene.slotId, projectId: scene.projectId, taskId: scene.taskId },
    );
    expect(booking.status).toBe('pending_confirmation');
    expect(await slotStatus(scene.slotId)).toBe('held');
  });

  it('expires each hold once when three sweepers run at the same time', async () => {
    const scenes = await Promise.all(Array.from({ length: 10 }, heldBooking));
    const ids = scenes.map((scene) => scene.bookingId);
    const sweepers = Array.from({ length: 3 }, () => new HoldExpiryService(new HoldExpiryRepository(db.pool)));
    const counts = await Promise.all(sweepers.map((s) => s.expireDue(20, AFTER_END, ids)));

    expect(counts.reduce((a, b) => a + b, 0)).toBe(10);
    for (const scene of scenes) {
      expect(await slotStatus(scene.slotId)).toBe('open');
      expect((await notices(scene.bookingId)).filter((n) => n.kind === 'hold_expired')).toHaveLength(1);
    }
  });

  it('lets exactly one of a late confirm and the sweeper win', async () => {
    const scenes = await Promise.all(Array.from({ length: 10 }, heldBooking));
    // The contractor's clock says the hold is still live, the sweeper's says it ran out:
    // the database decides who got there first.
    const bookings = new BookingService(new BookingRepository(db.pool), () => BEFORE_END);

    await Promise.all(
      scenes.map(async (scene) => {
        const [confirm, swept] = await Promise.allSettled([
          bookings.confirm({ id: scene.contractorUserId, role: 'contractor' }, scene.bookingId),
          sweeper.expireOne(AFTER_END, [scene.bookingId]),
        ]);
        const status = await bookingStatus(scene.bookingId);
        const expiredNotices = (await notices(scene.bookingId)).filter((n) => n.kind === 'hold_expired');

        if (status === 'confirmed') {
          expect(confirm.status).toBe('fulfilled');
          expect(swept).toEqual({ status: 'fulfilled', value: null });
          expect(await slotStatus(scene.slotId)).toBe('booked');
          expect(expiredNotices).toHaveLength(0);
        } else {
          expect(status).toBe('expired');
          expect(confirm.status).toBe('rejected');
          expect(confirm.status === 'rejected' && confirm.reason.code).toBe('booking_not_pending');
          expect(await slotStatus(scene.slotId)).toBe('open');
          expect(expiredNotices).toHaveLength(1);
        }
      }),
    );
  });
});
