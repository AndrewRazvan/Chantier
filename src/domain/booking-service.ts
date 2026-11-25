import { createHash } from 'node:crypto';
import { ProblemError } from './errors.js';
import type { Caller, Role } from './token-service.js';

export type BookingStatus =
  | 'pending_confirmation'
  | 'confirmed'
  | 'declined'
  | 'expired'
  | 'cancelled';

export type SlotStatus = 'open' | 'held' | 'booked';

/** A booking as the contract describes it. Times are ISO 8601 strings. */
export interface Booking {
  id: string;
  status: BookingStatus;
  note: string;
  holdExpiresAt: string;
  createdAt: string;
  slot: { id: string; startsAt: string; endsAt: string };
  contractor: { id: string; name: string; trade: string };
  project: { id: string; description: string; region: string; address: string };
  task: { id: string; title: string; trade: string };
}

export interface BookingRequest {
  slotId: string;
  projectId: string;
  taskId: string;
  note: string;
}

export interface NewBooking extends BookingRequest {
  homeownerId: string;
  holdExpiresAt: Date;
}

export interface SlotToBook {
  startsAt: Date;
  /** Every trade the slot's contractor offers, main trade first. */
  trades: string[];
}

export interface StoredResponse {
  requestHash: string;
  body: unknown;
}

/** One database transaction. A method that reports a conflict leaves it able only to roll back. */
export interface BookingTransaction {
  /**
   * Records the key as taken. Waits while another transaction holds the same key, then
   * returns that request's stored response, or null when this request now owns the key.
   */
  claimIdempotencyKey(callerId: string, key: string, requestHash: string): Promise<StoredResponse | null>;
  saveIdempotentResponse(callerId: string, key: string, status: number, body: unknown): Promise<void>;
  /** Null when the project does not exist or is not the owner's; `task` is null when it is not in the project. */
  findOwnedProjectTask(
    projectId: string,
    taskId: string,
    ownerId: string,
  ): Promise<{ task: { trade: string } | null } | null>;
  findSlot(slotId: string): Promise<SlotToBook | null>;
  /** Moves the slot from open to held in one statement. False when it was not open. */
  holdSlot(slotId: string): Promise<boolean>;
  /** The new booking's id, or which live-booking rule the database refused. */
  insertBooking(booking: NewBooking): Promise<string | 'slot_taken' | 'task_taken'>;
  /** The contractor notice, committed only if this hold commits. */
  enqueueSlotHeld(bookingId: string): Promise<void>;
  findBooking(bookingId: string, partyId: string): Promise<Booking | null>;
  /**
   * Moves a pending booking on the contractor's own slot to `status` in one statement,
   * only if its hold is still live at `holdLiveAt` when that is given. Returns the
   * booking's slot id, or null when nothing changed.
   */
  settlePendingBooking(
    bookingId: string,
    contractorUserId: string,
    status: 'confirmed' | 'declined',
    holdLiveAt: Date | null,
  ): Promise<string | null>;
  /** Moves the slot from `from` to `to` in one statement. False when it was not in `from`. */
  moveSlot(slotId: string, from: SlotStatus, to: SlotStatus): Promise<boolean>;
}

export interface BookingStore {
  /** Commits when `work` resolves and rolls back when it throws. */
  transaction<T>(work: (tx: BookingTransaction) => Promise<T>): Promise<T>;
  /** Only a booking the party made or that sits on the party's slot. */
  findBooking(bookingId: string, partyId: string): Promise<Booking | null>;
  /** Every booking the party made or that sits on the party's slots, soonest visit first. */
  listBookings(partyId: string, status: BookingStatus | null): Promise<Booking[]>;
}

const BOOKING_STATUSES: readonly BookingStatus[] = [
  'pending_confirmation',
  'confirmed',
  'declined',
  'expired',
  'cancelled',
];

const HOLD_MS = 24 * 60 * 60 * 1000;
const MAX_NOTE_LENGTH = 500;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IDEMPOTENCY_KEY = /^[\x21-\x7E]{8,128}$/;

const invalidInput = (detail: string) =>
  new ProblemError(422, 'validation_error', 'Request is not valid', detail);

const notFound = () => new ProblemError(404, 'not_found', 'Resource not found');

const slotUnavailable = () =>
  new ProblemError(409, 'slot_unavailable', 'This slot is already held or booked');

function requireRole(caller: Caller, role: Role): void {
  if (caller.role !== role) {
    throw new ProblemError(403, 'forbidden', 'This role cannot perform this operation');
  }
}

/** Lower case, because Postgres treats upper and lower case UUIDs as the same value. */
function readId(name: string, value: unknown): string {
  if (typeof value !== 'string' || !UUID.test(value)) {
    throw invalidInput(`${name} must be a UUID`);
  }
  return value.toLowerCase();
}

/** A malformed id in the path cannot name anything, so it is simply not found. */
function readPathId(value: unknown): string {
  if (typeof value !== 'string' || !UUID.test(value)) {
    throw notFound();
  }
  return value.toLowerCase();
}

function readIdempotencyKey(value: unknown): string {
  if (typeof value !== 'string' || !IDEMPOTENCY_KEY.test(value)) {
    throw invalidInput('Idempotency-Key header must be 8 to 128 printable ASCII characters');
  }
  return value;
}

function readBookingRequest(body: unknown): BookingRequest {
  const { slotId, projectId, taskId, note } = (body ?? {}) as Record<string, unknown>;
  if (note !== undefined && (typeof note !== 'string' || note.length > MAX_NOTE_LENGTH)) {
    throw invalidInput(`note must be a string of at most ${MAX_NOTE_LENGTH} characters`);
  }
  return {
    slotId: readId('slotId', slotId),
    projectId: readId('projectId', projectId),
    taskId: readId('taskId', taskId),
    note: note ?? '',
  };
}

/** Binds a key to the operation and its validated input, so key order in the JSON does not matter. */
function fingerprint(operation: string, request: BookingRequest): string {
  const { slotId, projectId, taskId, note } = request;
  return createHash('sha256')
    .update(JSON.stringify([operation, slotId, projectId, taskId, note]))
    .digest('hex');
}

export class BookingService {
  constructor(
    private readonly store: BookingStore,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /**
   * Holds one slot for one task of the caller's project. The idempotency key, the slot
   * hold, the booking and the contractor notice commit together or not at all.
   */
  async create(
    caller: Caller,
    idempotencyKey: unknown,
    body: unknown,
  ): Promise<{ booking: Booking; replayed: boolean }> {
    requireRole(caller, 'homeowner');
    const key = readIdempotencyKey(idempotencyKey);
    const request = readBookingRequest(body);
    const requestHash = fingerprint('POST /v1/bookings', request);

    return this.store.transaction(async (tx) => {
      const earlier = await tx.claimIdempotencyKey(caller.id, key, requestHash);
      if (earlier) {
        if (earlier.requestHash !== requestHash) {
          throw new ProblemError(
            409,
            'idempotency_key_reused',
            'This Idempotency-Key was already used for a different request',
          );
        }
        return { booking: earlier.body as Booking, replayed: true };
      }

      const project = await tx.findOwnedProjectTask(request.projectId, request.taskId, caller.id);
      if (!project) {
        throw notFound();
      }
      if (!project.task) {
        throw invalidInput('taskId is not a task of this project');
      }

      const slot = await tx.findSlot(request.slotId);
      if (!slot) {
        throw notFound();
      }
      const now = this.now();
      if (slot.startsAt <= now) {
        throw invalidInput('the slot has already started');
      }
      // Since 0.4.0 a contractor may offer several trades; any of them will do.
      if (!slot.trades.includes(project.task.trade)) {
        throw invalidInput(`the task needs a ${project.task.trade} contractor`);
      }

      // The only decision about who gets the slot. Reading the status earlier and
      // acting on it would let every concurrent request see "open" and win.
      if (!(await tx.holdSlot(request.slotId))) {
        throw slotUnavailable();
      }

      const holdExpiresAt = new Date(Math.min(now.getTime() + HOLD_MS, slot.startsAt.getTime()));
      const bookingId = await tx.insertBooking({ ...request, homeownerId: caller.id, holdExpiresAt });
      if (bookingId === 'slot_taken') {
        throw slotUnavailable();
      }
      if (bookingId === 'task_taken') {
        throw invalidInput('this task already has a live booking');
      }

      const booking = await tx.findBooking(bookingId, caller.id);
      if (!booking) {
        throw new Error('a booking created in this transaction could not be read back');
      }
      await tx.enqueueSlotHeld(bookingId);
      await tx.saveIdempotentResponse(caller.id, key, 201, booking);
      return { booking, replayed: false };
    });
  }

  /**
   * A homeowner gets the bookings they made, a contractor the bookings on their slots.
   * Both come from one rule, scoped to the caller in the query, so there is nothing to
   * filter afterwards and no way to name someone else.
   */
  async list(caller: Caller, status: unknown): Promise<Booking[]> {
    if (status !== undefined && !BOOKING_STATUSES.includes(status as BookingStatus)) {
      throw invalidInput(`status must be one of ${BOOKING_STATUSES.join(', ')}`);
    }
    return this.store.listBookings(caller.id, (status as BookingStatus | undefined) ?? null);
  }

  /** Visible to the homeowner who made it and the contractor who owns the slot. */
  async find(caller: Caller, bookingId: unknown): Promise<Booking> {
    const booking = await this.store.findBooking(readPathId(bookingId), caller.id);
    if (!booking) {
      throw notFound();
    }
    return booking;
  }

  /** The slot owner accepts. Only while the booking is pending and its hold is live. */
  confirm(caller: Caller, bookingId: unknown): Promise<Booking> {
    return this.settle(caller, bookingId, 'confirmed', 'booked');
  }

  /** The slot owner refuses, which opens the slot again. Only while the booking is pending. */
  decline(caller: Caller, bookingId: unknown): Promise<Booking> {
    return this.settle(caller, bookingId, 'declined', 'open');
  }

  /**
   * Confirm, decline and hold expiry each change a booking only from pending, in one
   * conditional statement, so when they race exactly one of them takes effect.
   */
  private async settle(
    caller: Caller,
    bookingId: unknown,
    outcome: 'confirmed' | 'declined',
    slotOutcome: SlotStatus,
  ): Promise<Booking> {
    requireRole(caller, 'contractor');
    const id = readPathId(bookingId);
    const holdLiveAt = outcome === 'confirmed' ? this.now() : null;

    return this.store.transaction(async (tx) => {
      const slotId = await tx.settlePendingBooking(id, caller.id, outcome, holdLiveAt);
      if (slotId && !(await tx.moveSlot(slotId, 'held', slotOutcome))) {
        throw new Error(`slot ${slotId} of a pending booking was not held`);
      }

      const booking = await tx.findBooking(id, caller.id);
      if (!booking) {
        throw notFound();
      }
      // A repeated call that already succeeded gets the same answer, so it is safe to retry.
      if (booking.status !== outcome) {
        throw new ProblemError(
          409,
          'booking_not_pending',
          'This booking is no longer waiting for an answer',
          booking.status === 'pending_confirmation'
            ? 'the hold on this booking has expired'
            : `the booking is already ${booking.status}`,
        );
      }
      return booking;
    });
  }
}
