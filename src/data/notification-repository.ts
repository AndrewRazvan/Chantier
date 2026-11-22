import type pg from 'pg';
import { noticeIdempotencyKey } from '../domain/notification-service.js';

/** Inserts the contractor notice in the caller's open transaction. */
export async function enqueueSlotHeldNotice(client: pg.PoolClient, bookingId: string): Promise<void> {
  await client.query(
    `INSERT INTO notification_outbox (booking_id, kind, idempotency_key)
     VALUES ($1, 'slot_held', $2)`,
    [bookingId, noticeIdempotencyKey('slot_held', bookingId)],
  );
}
