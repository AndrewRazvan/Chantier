import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { createDatabase } from '../src/data/db.js';
import { NotificationRepository, enqueueSlotHeldNotice } from '../src/data/notification-repository.js';
import {
  NotificationService,
  type Mailer,
  type OutboundMessage,
} from '../src/domain/notification-service.js';

// Needs a migrated Postgres, like the other integration tests.
const url = process.env.TEST_DATABASE_URL;
const EMAIL_DOMAIN = 'notify-test.chantier.invalid';

describe.skipIf(!url)('notification outbox against Postgres', () => {
  const db = createDatabase(url ?? '');
  const repository = new NotificationRepository(db.pool);
  const one = async <T>(sql: string, params: unknown[] = []) =>
    (await db.pool.query(sql, params)).rows[0] as T;

  afterAll(async () => {
    await db.pool.query(`DELETE FROM users WHERE email LIKE $1`, [`%@${EMAIL_DOMAIN}`]);
    await db.close();
  });

  async function scene() {
    const homeownerEmail = `${randomUUID()}@${EMAIL_DOMAIN}`;
    const contractorEmail = `${randomUUID()}@${EMAIL_DOMAIN}`;
    const homeowner = await one<{ id: string }>(
      `INSERT INTO users (email, password_hash, role) VALUES ($1, 'x', 'homeowner') RETURNING id`,
      [homeownerEmail],
    );
    const contractorUser = await one<{ id: string }>(
      `INSERT INTO users (email, password_hash, role) VALUES ($1, 'x', 'contractor') RETURNING id`,
      [contractorEmail],
    );
    const contractor = await one<{ id: string }>(
      `INSERT INTO contractors (user_id, company_name, trade, regions)
       VALUES ($1, 'Plomberie Test', 'plumbing', ARRAY['Laval']) RETURNING id`,
      [contractorUser.id],
    );
    const other = await one<{ id: string }>(
      `INSERT INTO users (email, password_hash, role) VALUES ($1, 'x', 'contractor') RETURNING id`,
      [`${randomUUID()}@${EMAIL_DOMAIN}`],
    );
    const otherContractor = await one<{ id: string }>(
      `INSERT INTO contractors (user_id, company_name, trade, regions)
       VALUES ($1, 'Autre Plomberie', 'plumbing', ARRAY['Laval']) RETURNING id`,
      [other.id],
    );
    const project = await one<{ id: string }>(
      `INSERT INTO projects (owner_id, description, region, address)
       VALUES ($1, 'Fix the sink', 'Laval', '1 rue Test') RETURNING id`,
      [homeowner.id],
    );
    const task = await one<{ id: string }>(
      `INSERT INTO tasks (project_id, position, title, trade)
       VALUES ($1, 1, 'Rough-in', 'plumbing') RETURNING id`,
      [project.id],
    );
    const slot = await one<{ id: string }>(
      `INSERT INTO slots (contractor_id, starts_at, ends_at, status)
       VALUES ($1, '2030-06-01T15:00:00Z', '2030-06-01T16:00:00Z', 'held') RETURNING id`,
      [contractor.id],
    );
    // The homeowner is offered the five soonest open visits. An hour from now is sooner
    // than any seeded slot, so this one is listed even on a database with demo data.
    await one(
      `INSERT INTO slots (contractor_id, starts_at, ends_at)
       VALUES ($1, now() + interval '1 hour', now() + interval '2 hours') RETURNING id`,
      [otherContractor.id],
    );
    const booking = await one<{ id: string }>(
      `INSERT INTO bookings (slot_id, project_id, task_id, homeowner_id, hold_expires_at)
       VALUES ($1, $2, $3, $4, '2030-05-31T15:00:00Z') RETURNING id`,
      [slot.id, project.id, task.id, homeowner.id],
    );
    const client = await db.pool.connect();
    try {
      await enqueueSlotHeldNotice(client, booking.id);
    } finally {
      client.release();
    }
    return { bookingId: booking.id, slotId: slot.id, contractorEmail, homeownerEmail };
  }

  it('dead-letters a notice left pending after its last attempt was counted', async () => {
    const { bookingId, slotId } = await scene();
    await db.pool.query(
      `UPDATE notification_outbox
       SET attempts = 6, next_attempt_at = '2029-01-01T00:00:00Z', last_error = 'worker died'
       WHERE booking_id = $1`,
      [bookingId],
    );
    const mailer: Mailer = {
      async send() {
        throw new Error('still down');
      },
    };
    const outcome = await new NotificationService(repository, mailer).dispatchOne(
      new Date('2030-01-01T00:00:00Z'),
      bookingId,
    );
    expect(outcome).toBe('dead');
    const booking = await one<{ status: string }>(`SELECT status FROM bookings WHERE id = $1`, [bookingId]);
    const slot = await one<{ status: string }>(`SELECT status FROM slots WHERE id = $1`, [slotId]);
    expect(booking.status).toBe('pending_confirmation');
    expect(slot.status).toBe('held');
  });

  it('lets only one of two workers claim a due notice', async () => {
    const { bookingId } = await scene();
    const now = new Date('2030-01-01T00:00:00Z');
    const claimed = await Promise.all([
      repository.claimDue(now, bookingId),
      repository.claimDue(now, bookingId),
    ]);
    const winners = claimed.filter((row) => row !== null);
    expect(winners).toHaveLength(1);
    expect(winners[0]!.bookingId).toBe(bookingId);
    expect(winners[0]!.attempts).toBe(1);
    expect(winners[0]!.idempotencyKey).toBe(`slot_held:${bookingId}`);
  });

  it('sends the stored idempotency key once', async () => {
    const { bookingId, contractorEmail } = await scene();
    const sent: OutboundMessage[] = [];
    const mailer: Mailer = {
      async send(message) {
        sent.push(message);
      },
    };
    const outcome = await new NotificationService(repository, mailer).dispatchOne(
      new Date('2030-01-01T00:00:00Z'),
      bookingId,
    );
    expect(outcome).toBe('sent');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      to: contractorEmail,
      idempotencyKey: `slot_held:${bookingId}`,
    });
    expect(sent[0]!.text).toContain('Plomberie Test');
    const row = await one<{ status: string }>(
      `SELECT status FROM notification_outbox WHERE booking_id = $1 AND kind = 'slot_held'`,
      [bookingId],
    );
    expect(row.status).toBe('sent');
  });

  it('dead-letters the sixth failure, mails the homeowner, and leaves the slot held', async () => {
    const { bookingId, slotId, homeownerEmail } = await scene();
    const mailer: Mailer = {
      async send() {
        throw new Error('mailpit is down');
      },
    };
    const service = new NotificationService(repository, mailer, () => 0);
    let now = new Date('2030-01-01T00:00:00Z');
    const outcomes: string[] = [];
    for (let attempt = 0; attempt < 6; attempt += 1) {
      outcomes.push(await service.dispatchOne(now, bookingId));
      now = new Date(now.getTime() + 120_000);
    }
    expect(outcomes).toEqual(['retry', 'retry', 'retry', 'retry', 'retry', 'dead']);

    const held = await one<{ status: string; attempts: number; last_error: string }>(
      `SELECT status, attempts, last_error FROM notification_outbox
       WHERE booking_id = $1 AND kind = 'slot_held'`,
      [bookingId],
    );
    expect(held).toMatchObject({ status: 'dead', attempts: 6, last_error: 'mailpit is down' });

    const homeowner = await one<{ status: string; idempotency_key: string }>(
      `SELECT status, idempotency_key FROM notification_outbox
       WHERE booking_id = $1 AND kind = 'hold_undeliverable'`,
      [bookingId],
    );
    expect(homeowner).toEqual({
      status: 'pending',
      idempotency_key: `hold_undeliverable:${bookingId}`,
    });

    const followUp = await service.dispatchOne(now, bookingId);
    expect(followUp).toBe('retry');
    const sent: OutboundMessage[] = [];
    const delivering: Mailer = {
      async send(message) {
        sent.push(message);
      },
    };
    now = new Date(now.getTime() + 120_000);
    expect(await new NotificationService(repository, delivering).dispatchOne(now, bookingId)).toBe('sent');
    expect(sent[0]).toMatchObject({ to: homeownerEmail, idempotencyKey: `hold_undeliverable:${bookingId}` });
    expect(sent[0]!.text).toContain('Autre Plomberie');

    const booking = await one<{ status: string }>(`SELECT status FROM bookings WHERE id = $1`, [bookingId]);
    const slot = await one<{ status: string }>(`SELECT status FROM slots WHERE id = $1`, [slotId]);
    expect(booking.status).toBe('pending_confirmation');
    expect(slot.status).toBe('held');
  });
});
