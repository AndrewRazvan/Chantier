import type pg from 'pg';
import type {
  Booking,
  BookingStatus,
  BookingStore,
  BookingTransaction,
  NewBooking,
  SlotStatus,
  SlotToBook,
  StoredResponse,
} from '../domain/booking-service.js';
import { claimIdempotencyKey, saveIdempotentResponse } from './idempotency.js';
import { enqueueSlotHeldNotice } from './notification-repository.js';

const UNIQUE_VIOLATION = '23505';

type Queryable = Pick<pg.Pool, 'query'>;

interface BookingRow {
  id: string;
  status: BookingStatus;
  note: string;
  hold_expires_at: Date;
  created_at: Date;
  slot_id: string;
  starts_at: Date;
  ends_at: Date;
  contractor_id: string;
  company_name: string;
  contractor_trade: string;
  project_id: string;
  description: string;
  region: string;
  address: string;
  task_id: string;
  title: string;
  task_trade: string;
}

const toBooking = (row: BookingRow): Booking => ({
  id: row.id,
  status: row.status,
  note: row.note,
  holdExpiresAt: row.hold_expires_at.toISOString(),
  createdAt: row.created_at.toISOString(),
  slot: { id: row.slot_id, startsAt: row.starts_at.toISOString(), endsAt: row.ends_at.toISOString() },
  contractor: { id: row.contractor_id, name: row.company_name, trade: row.contractor_trade },
  project: {
    id: row.project_id,
    description: row.description,
    region: row.region,
    address: row.address,
  },
  task: { id: row.task_id, title: row.title, trade: row.task_trade },
});

const BOOKING_SELECT = `
  SELECT b.id, b.status, b.note, b.hold_expires_at, b.created_at,
         s.id AS slot_id, s.starts_at, s.ends_at,
         c.id AS contractor_id, c.company_name, c.trade AS contractor_trade,
         p.id AS project_id, p.description, p.region, p.address,
         t.id AS task_id, t.title, t.trade AS task_trade
  FROM bookings b
  JOIN slots s ON s.id = b.slot_id
  JOIN contractors c ON c.id = s.contractor_id
  JOIN projects p ON p.id = b.project_id
  JOIN tasks t ON t.id = b.task_id`;

/**
 * The ownership rule is part of the query, so another user's booking is never read: the
 * party is the homeowner who made it or the contractor whose slot it is on.
 */
async function selectBooking(db: Queryable, bookingId: string, partyId: string) {
  const { rows } = await db.query<BookingRow>(
    `${BOOKING_SELECT}
     WHERE b.id = $1 AND (b.homeowner_id = $2 OR c.user_id = $2)`,
    [bookingId, partyId],
  );
  return rows[0] ? toBooking(rows[0]) : null;
}

/** Every booking the party is on, by the same rule as `selectBooking`, soonest visit first. */
async function selectBookings(db: Queryable, partyId: string, status: BookingStatus | null) {
  const { rows } = await db.query<BookingRow>(
    `${BOOKING_SELECT}
     WHERE (b.homeowner_id = $1 OR c.user_id = $1)
       AND ($2::booking_status IS NULL OR b.status = $2)
     ORDER BY s.starts_at, b.id`,
    [partyId, status],
  );
  return rows.map(toBooking);
}

class PgBookingTransaction implements BookingTransaction {
  constructor(private readonly client: pg.PoolClient) {}

  claimIdempotencyKey(
    callerId: string,
    key: string,
    requestHash: string,
  ): Promise<StoredResponse | null> {
    return claimIdempotencyKey(this.client, callerId, key, requestHash);
  }

  saveIdempotentResponse(callerId: string, key: string, status: number, body: unknown) {
    return saveIdempotentResponse(this.client, callerId, key, status, body);
  }

  async findOwnedProjectTask(projectId: string, taskId: string, ownerId: string) {
    const { rows } = await this.client.query<{ trade: string | null }>(
      `SELECT t.trade
       FROM projects p
       LEFT JOIN tasks t ON t.project_id = p.id AND t.id = $2
       WHERE p.id = $1 AND p.owner_id = $3`,
      [projectId, taskId, ownerId],
    );
    const row = rows[0];
    if (!row) {
      return null;
    }
    return { task: row.trade === null ? null : { trade: row.trade } };
  }

  async findSlot(slotId: string): Promise<SlotToBook | null> {
    const { rows } = await this.client.query<{ starts_at: Date; trade: string; other_trades: string[] }>(
      `SELECT s.starts_at, c.trade, c.other_trades
       FROM slots s JOIN contractors c ON c.id = s.contractor_id
       WHERE s.id = $1`,
      [slotId],
    );
    const row = rows[0];
    return row ? { startsAt: row.starts_at, trades: [row.trade, ...row.other_trades] } : null;
  }

  async holdSlot(slotId: string): Promise<boolean> {
    // Relies on READ COMMITTED: a request that waited on the winner's row lock re-checks
    // `status = 'open'` against the committed row, finds 'held' and updates nothing.
    const { rowCount } = await this.client.query(
      `UPDATE slots SET status = 'held' WHERE id = $1 AND status = 'open'`,
      [slotId],
    );
    return rowCount === 1;
  }

  async insertBooking(booking: NewBooking): Promise<string | 'slot_taken' | 'task_taken'> {
    try {
      const { rows } = await this.client.query<{ id: string }>(
        `INSERT INTO bookings (slot_id, project_id, task_id, homeowner_id, note, hold_expires_at)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id`,
        [
          booking.slotId,
          booking.projectId,
          booking.taskId,
          booking.homeownerId,
          booking.note,
          booking.holdExpiresAt,
        ],
      );
      return rows[0]!.id;
    } catch (error) {
      const { code, constraint } = error as { code?: string; constraint?: string };
      if (code === UNIQUE_VIOLATION && constraint === 'bookings_live_slot_unique') {
        return 'slot_taken';
      }
      if (code === UNIQUE_VIOLATION && constraint === 'bookings_live_task_unique') {
        return 'task_taken';
      }
      throw error;
    }
  }

  findBooking(bookingId: string, partyId: string): Promise<Booking | null> {
    return selectBooking(this.client, bookingId, partyId);
  }

  enqueueSlotHeld(bookingId: string): Promise<void> {
    return enqueueSlotHeldNotice(this.client, bookingId);
  }

  async settlePendingBooking(
    bookingId: string,
    contractorUserId: string,
    status: 'confirmed' | 'declined',
    holdLiveAt: Date | null,
  ): Promise<string | null> {
    const { rows } = await this.client.query<{ slot_id: string }>(
      `UPDATE bookings b SET status = $3
       FROM slots s JOIN contractors c ON c.id = s.contractor_id
       WHERE b.id = $1 AND s.id = b.slot_id AND c.user_id = $2
         AND b.status = 'pending_confirmation'
         AND ($4::timestamptz IS NULL OR b.hold_expires_at > $4)
       RETURNING b.slot_id`,
      [bookingId, contractorUserId, status, holdLiveAt],
    );
    return rows[0]?.slot_id ?? null;
  }

  async moveSlot(slotId: string, from: SlotStatus, to: SlotStatus): Promise<boolean> {
    const { rowCount } = await this.client.query(
      `UPDATE slots SET status = $3 WHERE id = $1 AND status = $2`,
      [slotId, from, to],
    );
    return rowCount === 1;
  }
}

export class BookingRepository implements BookingStore {
  constructor(private readonly pool: pg.Pool) {}

  async transaction<T>(work: (tx: BookingTransaction) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await work(new PgBookingTransaction(client));
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  findBooking(bookingId: string, partyId: string): Promise<Booking | null> {
    return selectBooking(this.pool, bookingId, partyId);
  }

  listBookings(partyId: string, status: BookingStatus | null): Promise<Booking[]> {
    return selectBookings(this.pool, partyId, status);
  }
}
