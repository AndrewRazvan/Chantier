import type pg from 'pg';
import {
  DELIVERY_LEASE_MS,
  noticeIdempotencyKey,
  type AlternativeVisit,
  type DueNotice,
  type NoticeContent,
  type NoticeKind,
  type NotificationStore,
} from '../domain/notification-service.js';

/** Inserts the homeowner's expiry notice in the sweeper's open transaction. */
export async function enqueueHoldExpiredNotice(client: pg.PoolClient, bookingId: string): Promise<void> {
  await client.query(
    `INSERT INTO notification_outbox (booking_id, kind, idempotency_key)
     VALUES ($1, 'hold_expired', $2)
     ON CONFLICT (booking_id, kind) DO NOTHING`,
    [bookingId, noticeIdempotencyKey('hold_expired', bookingId)],
  );
}

/** Inserts the contractor notice in the caller's open transaction. */
export async function enqueueSlotHeldNotice(client: pg.PoolClient, bookingId: string): Promise<void> {
  await client.query(
    `INSERT INTO notification_outbox (booking_id, kind, idempotency_key)
     VALUES ($1, 'slot_held', $2)`,
    [bookingId, noticeIdempotencyKey('slot_held', bookingId)],
  );
}

interface DueRow {
  id: string;
  booking_id: string;
  kind: NoticeKind;
  idempotency_key: string;
}

interface ContentRow {
  recipient_email: string;
  company_name: string;
  trade: string;
  task_title: string;
  address: string;
  region: string;
  starts_at: Date;
  hold_expires_at: Date;
  slot_id: string;
}

export class NotificationRepository implements NotificationStore {
  constructor(private readonly pool: pg.Pool) {}

  async claimDue(now: Date, onlyBookingId?: string): Promise<DueNotice | null> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // FOR UPDATE holds the row until COMMIT, so a second worker cannot send it too.
      // SKIP LOCKED makes that worker take another notice instead of waiting. The lease
      // hides the row before the send, so a crash is retried later rather than immediately
      // by someone else. The attempt is counted now: a send we failed to record still costs one.
      const { rows } = await client.query<DueRow>(
        `SELECT id, booking_id, kind, idempotency_key
         FROM notification_outbox
         WHERE status = 'pending' AND next_attempt_at <= $1
           AND ($2::uuid IS NULL OR booking_id = $2)
         ORDER BY next_attempt_at, id
         LIMIT 1
         FOR UPDATE SKIP LOCKED`,
        [now, onlyBookingId ?? null],
      );
      const row = rows[0];
      if (!row) {
        await client.query('COMMIT');
        return null;
      }
      // Cap at 6. A crash after the last claim leaves the row pending with attempts = 6;
      // incrementing again would violate the check and the worker would retry that error forever.
      const updated = await client.query<{ attempts: number }>(
        `UPDATE notification_outbox
         SET attempts = LEAST(attempts + 1, 6), next_attempt_at = $2
         WHERE id = $1 AND status = 'pending'
         RETURNING attempts`,
        [row.id, new Date(now.getTime() + DELIVERY_LEASE_MS)],
      );
      await client.query('COMMIT');
      const attempts = updated.rows[0]?.attempts;
      if (attempts === undefined) {
        return null;
      }
      return {
        id: row.id,
        bookingId: row.booking_id,
        kind: row.kind,
        idempotencyKey: row.idempotency_key,
        attempts,
      };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async loadContent(notice: DueNotice): Promise<NoticeContent | null> {
    const { rows } = await this.pool.query<ContentRow>(
      `SELECT CASE WHEN $2::notification_kind = 'slot_held'
                   THEN contractor_user.email ELSE homeowner.email END AS recipient_email,
              c.company_name, t.trade, t.title AS task_title, p.address, p.region,
              s.starts_at, b.hold_expires_at, b.slot_id
       FROM bookings b
       JOIN slots s ON s.id = b.slot_id
       JOIN contractors c ON c.id = s.contractor_id
       JOIN users contractor_user ON contractor_user.id = c.user_id
       JOIN users homeowner ON homeowner.id = b.homeowner_id
       JOIN tasks t ON t.id = b.task_id
       JOIN projects p ON p.id = b.project_id
       WHERE b.id = $1`,
      [notice.bookingId, notice.kind],
    );
    const row = rows[0];
    if (!row) {
      return null;
    }
    return {
      kind: notice.kind,
      idempotencyKey: notice.idempotencyKey,
      recipientEmail: row.recipient_email,
      contractorName: row.company_name,
      trade: row.trade,
      taskTitle: row.task_title,
      address: row.address,
      region: row.region,
      startsAt: row.starts_at,
      holdExpiresAt: row.hold_expires_at,
      alternatives: notice.kind === 'slot_held' ? [] : await this.alternatives(row),
    };
  }

  /**
   * Other open visits for the task's trade (row.trade is the task's, not the booked
   * contractor's main trade), from any contractor who offers it in the project's region.
   */
  private async alternatives(row: ContentRow): Promise<AlternativeVisit[]> {
    const { rows } = await this.pool.query<{ company_name: string; starts_at: Date }>(
      `SELECT c.company_name, s.starts_at
       FROM slots s
       JOIN contractors c ON c.id = s.contractor_id
       WHERE s.status = 'open'
         AND (c.trade = $1 OR $1 = ANY (c.other_trades))
         AND $2 = ANY (c.regions)
         AND s.starts_at > now()
         AND s.id <> $3
       ORDER BY s.starts_at
       LIMIT 5`,
      [row.trade, row.region, row.slot_id],
    );
    return rows.map((visit) => ({ companyName: visit.company_name, startsAt: visit.starts_at }));
  }

  async markSent(id: string, now: Date): Promise<void> {
    await this.pool.query(
      `UPDATE notification_outbox
       SET status = 'sent', sent_at = $2, last_error = NULL
       WHERE id = $1 AND status = 'pending'`,
      [id, now],
    );
  }

  async scheduleRetry(id: string, error: string, nextAttemptAt: Date): Promise<void> {
    await this.pool.query(
      `UPDATE notification_outbox
       SET next_attempt_at = $2, last_error = $3
       WHERE id = $1 AND status = 'pending'`,
      [id, nextAttemptAt, error],
    );
  }

  async deadLetter(notice: DueNotice, error: string, _now: Date): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `UPDATE notification_outbox SET status = 'dead', last_error = $2
         WHERE id = $1 AND status = 'pending'`,
        [notice.id, error],
      );
      // A separate row, so the homeowner mail has its own key and its own six attempts.
      // The booking and the slot are left alone for the hold-expiry sweeper.
      if (notice.kind === 'slot_held') {
        await client.query(
          `INSERT INTO notification_outbox (booking_id, kind, idempotency_key)
           SELECT $1, 'hold_undeliverable', $2
           WHERE EXISTS (SELECT 1 FROM bookings WHERE id = $1)
           ON CONFLICT (booking_id, kind) DO NOTHING`,
          [notice.bookingId, noticeIdempotencyKey('hold_undeliverable', notice.bookingId)],
        );
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}
