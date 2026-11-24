import type pg from 'pg';
import type {
  ExpiredHold,
  HoldExpiryStore,
  HoldExpiryTransaction,
} from '../domain/hold-expiry-service.js';
import { enqueueHoldExpiredNotice } from './notification-repository.js';

class PgHoldExpiryTransaction implements HoldExpiryTransaction {
  constructor(private readonly client: pg.PoolClient) {}

  async expireNextHold(now: Date, onlyBookingIds?: string[]): Promise<ExpiredHold | null> {
    // The subquery picks the oldest expired hold (bookings_expiring_idx) and locks it.
    // SKIP LOCKED: a booking that a confirm, a decline or another sweeper has locked is
    // passed over, not waited on. Once that transaction commits the booking is no longer
    // pending, or it is still pending and the next tick takes it. The outer WHERE repeats
    // the conditions so the statement says what it does even without the subquery.
    const { rows } = await this.client.query<{ id: string; slot_id: string }>(
      `UPDATE bookings SET status = 'expired'
       WHERE id = (
           SELECT id FROM bookings
           WHERE status = 'pending_confirmation' AND hold_expires_at <= $1
             AND ($2::uuid[] IS NULL OR id = ANY ($2))
           ORDER BY hold_expires_at, id
           LIMIT 1
           FOR UPDATE SKIP LOCKED
         )
         AND status = 'pending_confirmation' AND hold_expires_at <= $1
       RETURNING id, slot_id`,
      [now, onlyBookingIds ?? null],
    );
    const row = rows[0];
    return row ? { bookingId: row.id, slotId: row.slot_id } : null;
  }

  async releaseSlot(slotId: string): Promise<boolean> {
    const { rowCount } = await this.client.query(
      `UPDATE slots SET status = 'open' WHERE id = $1 AND status = 'held'`,
      [slotId],
    );
    return rowCount === 1;
  }

  /**
   * Marks them dead, the outbox's "a person should look at this" state: a contractor
   * notice that never arrived before the hold ran out is exactly what the dead letter is
   * for. markSent and scheduleRetry only touch pending rows, so a worker that is sending
   * one of these right now cannot bring it back.
   */
  async closePendingNotices(bookingId: string, reason: string): Promise<number> {
    const { rowCount } = await this.client.query(
      `UPDATE notification_outbox SET status = 'dead', last_error = $2
       WHERE booking_id = $1 AND status = 'pending'`,
      [bookingId, reason],
    );
    return rowCount ?? 0;
  }

  enqueueHoldExpired(bookingId: string): Promise<void> {
    return enqueueHoldExpiredNotice(this.client, bookingId);
  }
}

export class HoldExpiryRepository implements HoldExpiryStore {
  constructor(private readonly pool: pg.Pool) {}

  async transaction<T>(work: (tx: HoldExpiryTransaction) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await work(new PgHoldExpiryTransaction(client));
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}
