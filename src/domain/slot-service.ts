import { createHash } from 'node:crypto';
import type { SlotStatus } from './booking-service.js';
import { ProblemError } from './errors.js';
import type { Caller } from './token-service.js';
import {
  invalidInput,
  notFound,
  readDateTime,
  readIdempotencyKey,
  readPathId,
  requireRole,
} from './validation.js';

/** A slot as the contract describes it. Times are ISO 8601 strings. */
export interface Slot {
  id: string;
  contractorId: string;
  startsAt: string;
  endsAt: string;
  status: SlotStatus;
}

export interface SlotRange {
  from: Date;
  to: Date;
}

export interface StoredResponse {
  requestHash: string;
  body: unknown;
}

/** One database transaction. A method that reports a conflict leaves it able only to roll back. */
export interface SlotTransaction {
  /** Same contract as the booking transaction's: waits on a concurrent holder of the key. */
  claimIdempotencyKey(callerId: string, key: string, requestHash: string): Promise<StoredResponse | null>;
  saveIdempotentResponse(callerId: string, key: string, status: number, body: unknown): Promise<void>;
  /** Inserts an open slot for the contractor profile of `userId`, or reports the clash. */
  insertSlot(userId: string, startsAt: Date, endsAt: Date): Promise<Slot | 'slot_exists' | 'no_profile'>;
}

export interface SlotStore {
  /** Commits when `work` resolves and rolls back when it throws. */
  transaction<T>(work: (tx: SlotTransaction) => Promise<T>): Promise<T>;
  /** Open slots only. Null when the contractor does not exist. */
  listOpen(contractorId: string, range: SlotRange): Promise<Slot[] | null>;
  /** Every slot of the contractor profile that belongs to `userId`, in any status. */
  listOwned(userId: string, range: SlotRange): Promise<Slot[]>;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_RANGE_MS = 14 * DAY_MS;
const MAX_RANGE_MS = 31 * DAY_MS;
const OPERATION = 'POST /v1/contractors/me/slots';

/** Binds the key to the operation and the instants, so "Z" and "+00:00" count as one body. */
function fingerprint(startsAt: Date, endsAt: Date): string {
  return createHash('sha256')
    .update(JSON.stringify([OPERATION, startsAt.toISOString(), endsAt.toISOString()]))
    .digest('hex');
}

export class SlotService {
  constructor(
    private readonly store: SlotStore,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /**
   * Publishes an open slot for the calling contractor. The idempotency key and the slot
   * commit together, so a retried request can never publish the slot twice.
   */
  async publish(
    caller: Caller,
    idempotencyKey: unknown,
    body: unknown,
  ): Promise<{ slot: Slot; replayed: boolean }> {
    requireRole(caller, 'contractor');
    const key = readIdempotencyKey(idempotencyKey);
    const fields = (body ?? {}) as Record<string, unknown>;
    const startsAt = readDateTime('startsAt', fields.startsAt);
    const endsAt = readDateTime('endsAt', fields.endsAt);
    if (endsAt <= startsAt) {
      throw invalidInput('endsAt must be after startsAt');
    }
    const requestHash = fingerprint(startsAt, endsAt);

    return this.store.transaction(async (tx) => {
      // Checked before "starts in the future", so a retry of a slot that has since
      // started still replays its original 201 instead of failing.
      const earlier = await tx.claimIdempotencyKey(caller.id, key, requestHash);
      if (earlier) {
        if (earlier.requestHash !== requestHash) {
          throw new ProblemError(
            409,
            'idempotency_key_reused',
            'This Idempotency-Key was already used for a different request',
          );
        }
        return { slot: earlier.body as Slot, replayed: true };
      }

      if (startsAt <= this.now()) {
        throw invalidInput('startsAt must be in the future');
      }

      const slot = await tx.insertSlot(caller.id, startsAt, endsAt);
      if (slot === 'slot_exists') {
        throw new ProblemError(409, 'slot_exists', 'You already have a slot starting at that time');
      }
      if (slot === 'no_profile') {
        throw new Error(`contractor user ${caller.id} has no contractor profile`);
      }
      await tx.saveIdempotentResponse(caller.id, key, 201, slot);
      return { slot, replayed: false };
    });
  }

  /** Public: a contractor's open slots. Held and booked slots are not shown. */
  async listOpen(contractorId: unknown, query: unknown): Promise<Slot[]> {
    const id = readPathId(contractorId);
    const slots = await this.store.listOpen(id, this.readRange(query));
    if (!slots) {
      throw notFound();
    }
    return slots;
  }

  /** The calling contractor's own slots in every status. */
  async listMine(caller: Caller, query: unknown): Promise<Slot[]> {
    requireRole(caller, 'contractor');
    return this.store.listOwned(caller.id, this.readRange(query));
  }

  /** `from` defaults to now and `to` to 14 days after `from`; at most 31 days. */
  private readRange(query: unknown): SlotRange {
    const { from, to } = (query ?? {}) as Record<string, unknown>;
    const start = from === undefined ? this.now() : readDateTime('from', from);
    const end =
      to === undefined ? new Date(start.getTime() + DEFAULT_RANGE_MS) : readDateTime('to', to);
    if (end <= start) {
      throw invalidInput('to must be after from');
    }
    if (end.getTime() - start.getTime() > MAX_RANGE_MS) {
      throw invalidInput('the range may not exceed 31 days');
    }
    return { from: start, to: end };
  }
}
