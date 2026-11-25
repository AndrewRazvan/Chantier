import { describe, expect, it } from 'vitest';
import {
  BookingService,
  type Booking,
  type BookingStore,
  type BookingTransaction,
  type NewBooking,
} from '../src/domain/booking-service.js';
import type { Caller } from '../src/domain/token-service.js';

const NOW = new Date('2026-11-10T12:00:00Z');
const HOMEOWNER: Caller = { id: '11111111-1111-4111-8111-111111111111', role: 'homeowner' };
const CONTRACTOR: Caller = { id: '22222222-2222-4222-8222-222222222222', role: 'contractor' };
const KEY = 'click-0001';
const BODY = {
  slotId: '6f1d7c9e-1a0b-4c55-9a51-0c6d2f1b8e77',
  projectId: '7a2e8d0f-2b1c-4d66-8b62-1d7e3a2c9f88',
  taskId: '8b3f9e1a-3c2d-4e77-9c73-2e8f4b3d0a99',
};

/** A store that records what reached it. `stored` is the response an earlier request saved. */
function fakeStore({
  stored = null as { requestHash: string; body: unknown } | null,
  startsAt = new Date('2026-11-20T15:00:00Z'),
  trades = ['electrical'],
} = {}) {
  const inserted: NewBooking[] = [];
  const enqueued: string[] = [];
  let transactions = 0;
  let storedHash = '';
  const tx = {
    async claimIdempotencyKey(_caller: string, _key: string, hash: string) {
      storedHash = hash;
      return stored;
    },
    async saveIdempotentResponse() {},
    async findOwnedProjectTask() {
      return { task: { trade: 'electrical' } };
    },
    async findSlot() {
      return { startsAt, trades };
    },
    async holdSlot() {
      return true;
    },
    async insertBooking(booking: NewBooking) {
      inserted.push(booking);
      return 'new-booking-id';
    },
    async enqueueSlotHeld(bookingId: string) {
      enqueued.push(bookingId);
    },
    async findBooking(id: string) {
      return { id } as Booking;
    },
  } as unknown as BookingTransaction;
  const listed: { partyId: string; status: string | null }[] = [];
  const store: BookingStore = {
    async transaction(work) {
      transactions += 1;
      return work(tx);
    },
    async findBooking() {
      return null;
    },
    async listBookings(partyId, status) {
      listed.push({ partyId, status });
      return [];
    },
  };
  return { store, listed, inserted, enqueued, transactions: () => transactions, hash: () => storedHash };
}

const service = (store: BookingStore) => new BookingService(store, () => NOW);

describe('creating a booking', () => {
  it('holds for 24 hours when the slot is further away', async () => {
    const fake = fakeStore();
    await service(fake.store).create(HOMEOWNER, KEY, BODY);
    expect(fake.inserted[0]!.holdExpiresAt).toEqual(new Date('2026-11-11T12:00:00Z'));
  });

  it('holds only until the slot starts when that is sooner', async () => {
    const startsAt = new Date('2026-11-10T14:00:00Z');
    const fake = fakeStore({ startsAt });
    await service(fake.store).create(HOMEOWNER, KEY, BODY);
    expect(fake.inserted[0]!.holdExpiresAt).toEqual(startsAt);
  });

  it('defaults the note and lower-cases ids', async () => {
    const fake = fakeStore();
    await service(fake.store).create(HOMEOWNER, KEY, { ...BODY, slotId: BODY.slotId.toUpperCase() });
    expect(fake.inserted[0]).toMatchObject({ ...BODY, note: '', homeownerId: HOMEOWNER.id });
  });

  it('enqueues the contractor notice in the same transaction as the hold', async () => {
    const fake = fakeStore();
    await service(fake.store).create(HOMEOWNER, KEY, BODY);
    expect(fake.enqueued).toEqual(['new-booking-id']);
  });

  it('does not enqueue a notice when the request is replayed', async () => {
    const first = fakeStore();
    await service(first.store).create(HOMEOWNER, KEY, BODY);
    const earlier = { id: 'earlier-booking' };
    const retry = fakeStore({ stored: { requestHash: first.hash(), body: earlier } });
    await service(retry.store).create(HOMEOWNER, KEY, BODY);
    expect(retry.enqueued).toEqual([]);
  });

  it('replays the stored response without booking again', async () => {
    const first = fakeStore();
    await service(first.store).create(HOMEOWNER, KEY, BODY);
    const earlier = { id: 'earlier-booking' };
    const retry = fakeStore({ stored: { requestHash: first.hash(), body: earlier } });
    const result = await service(retry.store).create(HOMEOWNER, KEY, { ...BODY });
    expect(result).toEqual({ booking: earlier, replayed: true });
    expect(retry.inserted).toHaveLength(0);
  });

  it('refuses a key that was used for a different request', async () => {
    const fake = fakeStore({ stored: { requestHash: 'another request', body: {} } });
    await expect(service(fake.store).create(HOMEOWNER, KEY, BODY)).rejects.toMatchObject({
      status: 409,
      code: 'idempotency_key_reused',
    });
  });

  it('refuses a slot that starts now', async () => {
    const fake = fakeStore({ startsAt: NOW });
    await expect(service(fake.store).create(HOMEOWNER, KEY, BODY)).rejects.toMatchObject({
      status: 422,
    });
    expect(fake.inserted).toHaveLength(0);
  });

  it('refuses a contractor of another trade', async () => {
    const fake = fakeStore({ trades: ['plumbing'] });
    await expect(service(fake.store).create(HOMEOWNER, KEY, BODY)).rejects.toMatchObject({
      status: 422,
    });
  });

  it('accepts a contractor who offers the task’s trade besides their main one (0.4.0)', async () => {
    const fake = fakeStore({ trades: ['plumbing', 'electrical'] });
    await service(fake.store).create(HOMEOWNER, KEY, BODY);
    expect(fake.inserted).toHaveLength(1);
  });

  it.each([
    ['a contractor', CONTRACTOR, KEY, BODY, 403],
    ['no key', HOMEOWNER, undefined, BODY, 422],
    ['a key over 128 characters', HOMEOWNER, 'k'.repeat(129), BODY, 422],
    ['no body', HOMEOWNER, KEY, undefined, 422],
    ['a missing taskId', HOMEOWNER, KEY, { slotId: BODY.slotId, projectId: BODY.projectId }, 422],
  ])('refuses %s before opening a transaction', async (_name, caller, key, body, status) => {
    const fake = fakeStore();
    await expect(service(fake.store).create(caller, key, body)).rejects.toMatchObject({ status });
    expect(fake.transactions()).toBe(0);
  });
});

describe('settling a booking', () => {
  it.each(['confirm', 'decline'] as const)('refuses a homeowner who tries to %s', async (action) => {
    const fake = fakeStore();
    await expect(service(fake.store)[action](HOMEOWNER, BODY.slotId)).rejects.toMatchObject({
      status: 403,
    });
    expect(fake.transactions()).toBe(0);
  });
});

describe('listing bookings', () => {
  it('asks only for the caller’s bookings', async () => {
    const fake = fakeStore();
    await service(fake.store).list(HOMEOWNER, undefined);
    expect(fake.listed).toEqual([{ partyId: HOMEOWNER.id, status: null }]);
  });

  it('passes a valid status filter through', async () => {
    const fake = fakeStore();
    await service(fake.store).list(HOMEOWNER, 'pending_confirmation');
    expect(fake.listed[0]!.status).toBe('pending_confirmation');
  });

  it.each([['an unknown status', 'pending'], ['a repeated parameter', ['confirmed', 'declined']]])(
    'refuses %s with 422',
    async (_, status) => {
      const fake = fakeStore();
      await expect(service(fake.store).list(HOMEOWNER, status)).rejects.toMatchObject({
        status: 422,
        code: 'validation_error',
      });
      expect(fake.listed).toEqual([]);
    },
  );
});
