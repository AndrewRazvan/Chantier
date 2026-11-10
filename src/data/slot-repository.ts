import type pg from 'pg';
import type { SlotStatus } from '../domain/booking-service.js';
import type {
  Slot,
  SlotRange,
  SlotStore,
  SlotTransaction,
  StoredResponse,
} from '../domain/slot-service.js';
import { claimIdempotencyKey, saveIdempotentResponse } from './idempotency.js';

const UNIQUE_VIOLATION = '23505';
// Postgres's default name for UNIQUE (contractor_id, starts_at) in migration 003.
const SAME_START_CONSTRAINT = 'slots_contractor_id_starts_at_key';

interface SlotRow {
  id: string;
  contractor_id: string;
  starts_at: Date;
  ends_at: Date;
  status: SlotStatus;
}

const toSlot = (row: SlotRow): Slot => ({
  id: row.id,
  contractorId: row.contractor_id,
  startsAt: row.starts_at.toISOString(),
  endsAt: row.ends_at.toISOString(),
  status: row.status,
});

const SLOT_COLUMNS = 's.id, s.contractor_id, s.starts_at, s.ends_at, s.status';

class PgSlotTransaction implements SlotTransaction {
  constructor(private readonly client: pg.PoolClient) {}

  claimIdempotencyKey(callerId: string, key: string, requestHash: string): Promise<StoredResponse | null> {
    return claimIdempotencyKey(this.client, callerId, key, requestHash);
  }

  saveIdempotentResponse(callerId: string, key: string, status: number, body: unknown) {
    return saveIdempotentResponse(this.client, callerId, key, status, body);
  }

  async insertSlot(userId: string, startsAt: Date, endsAt: Date) {
    try {
      // The contractor is looked up from the caller's user id in the same statement, so a
      // contractor can only ever publish on their own calendar.
      const { rows } = await this.client.query<SlotRow>(
        `INSERT INTO slots (contractor_id, starts_at, ends_at)
         SELECT c.id, $2, $3 FROM contractors c WHERE c.user_id = $1
         RETURNING id, contractor_id, starts_at, ends_at, status`,
        [userId, startsAt, endsAt],
      );
      return rows[0] ? toSlot(rows[0]) : ('no_profile' as const);
    } catch (error) {
      const { code, constraint } = error as { code?: string; constraint?: string };
      if (code === UNIQUE_VIOLATION && constraint === SAME_START_CONSTRAINT) {
        return 'slot_exists' as const;
      }
      throw error;
    }
  }
}

export class SlotRepository implements SlotStore {
  constructor(private readonly pool: pg.Pool) {}

  async transaction<T>(work: (tx: SlotTransaction) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await work(new PgSlotTransaction(client));
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async listOpen(contractorId: string, { from, to }: SlotRange): Promise<Slot[] | null> {
    // The LEFT JOIN tells "no such contractor" (no row) from "no open slots" (one null row).
    const { rows } = await this.pool.query<SlotRow | { [K in keyof SlotRow]: null }>(
      `SELECT ${SLOT_COLUMNS}
       FROM contractors c
       LEFT JOIN slots s ON s.contractor_id = c.id AND s.status = 'open'
         AND s.starts_at >= $2 AND s.starts_at < $3
       WHERE c.id = $1
       ORDER BY s.starts_at, s.id`,
      [contractorId, from, to],
    );
    if (rows.length === 0) {
      return null;
    }
    return rows.filter((row): row is SlotRow => row.id !== null).map(toSlot);
  }

  async listOwned(userId: string, { from, to }: SlotRange): Promise<Slot[]> {
    const { rows } = await this.pool.query<SlotRow>(
      `SELECT ${SLOT_COLUMNS}
       FROM slots s JOIN contractors c ON c.id = s.contractor_id
       WHERE c.user_id = $1 AND s.starts_at >= $2 AND s.starts_at < $3
       ORDER BY s.starts_at, s.id`,
      [userId, from, to],
    );
    return rows.map(toSlot);
  }
}
