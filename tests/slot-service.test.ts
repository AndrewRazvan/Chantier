import { describe, expect, it } from 'vitest';
import {
  SlotService,
  type Slot,
  type SlotRange,
  type SlotStore,
  type SlotTransaction,
} from '../src/domain/slot-service.js';
import type { Caller } from '../src/domain/token-service.js';

const NOW = new Date('2026-11-10T12:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
const HOMEOWNER: Caller = { id: '11111111-1111-4111-8111-111111111111', role: 'homeowner' };
const CONTRACTOR: Caller = { id: '22222222-2222-4222-8222-222222222222', role: 'contractor' };
const CONTRACTOR_ID = '33333333-3333-4333-8333-333333333333';
const KEY = 'publish-0001';
const BODY = { startsAt: '2026-11-14T15:00:00Z', endsAt: '2026-11-14T16:00:00Z' };

/** A store that records what reached it. `stored` is the response an earlier request saved. */
function fakeStore({
  stored = null as { requestHash: string; body: unknown } | null,
  insertResult = 'new' as 'new' | 'slot_exists',
  contractorExists = true,
} = {}) {
  const inserted: { startsAt: Date; endsAt: Date }[] = [];
  const ranges: SlotRange[] = [];
  const hashes: string[] = [];
  const tx: SlotTransaction = {
    async claimIdempotencyKey(_caller, _key, hash) {
      hashes.push(hash);
      return stored;
    },
    async saveIdempotentResponse() {},
    async insertSlot(_userId, startsAt, endsAt) {
      inserted.push({ startsAt, endsAt });
      return insertResult === 'new' ? ({ id: 'new-slot' } as Slot) : 'slot_exists';
    },
  };
  const store: SlotStore = {
    transaction: (work) => work(tx),
    async listOpen(_id, range) {
      ranges.push(range);
      return contractorExists ? [] : null;
    },
    async listOwned(_userId, range) {
      ranges.push(range);
      return [];
    },
  };
  return { store, inserted, ranges, hashes };
}

const service = (store: SlotStore) => new SlotService(store, () => NOW);
const problem = (status: number, code: string) => expect.objectContaining({ status, code });

describe('SlotService.publish', () => {
  it('publishes a future slot', async () => {
    const { store, inserted } = fakeStore();
    const result = await service(store).publish(CONTRACTOR, KEY, BODY);
    expect(result).toEqual({ slot: { id: 'new-slot' }, replayed: false });
    expect(inserted).toEqual([{ startsAt: new Date(BODY.startsAt), endsAt: new Date(BODY.endsAt) }]);
  });

  it('gives the same fingerprint to the same instants written differently', async () => {
    const { store, hashes } = fakeStore();
    await service(store).publish(CONTRACTOR, KEY, BODY);
    await service(store).publish(CONTRACTOR, KEY, {
      startsAt: '2026-11-14T10:00:00-05:00',
      endsAt: '2026-11-14T11:00:00.000-05:00',
    });
    expect(hashes[0]).toBe(hashes[1]);
  });

  it('replays the stored response for a retry with the same body', async () => {
    const first = fakeStore();
    await service(first.store).publish(CONTRACTOR, KEY, BODY);
    const stored = { requestHash: first.hashes[0]!, body: { id: 'earlier-slot' } };

    const { store, inserted } = fakeStore({ stored });
    const result = await service(store).publish(CONTRACTOR, KEY, BODY);
    expect(result).toEqual({ slot: { id: 'earlier-slot' }, replayed: true });
    expect(inserted).toEqual([]);
  });

  it('replays a slot that has started since the first request', async () => {
    const first = fakeStore();
    await service(first.store).publish(CONTRACTOR, KEY, BODY);
    const stored = { requestHash: first.hashes[0]!, body: { id: 'earlier-slot' } };
    const later = new SlotService(fakeStore({ stored }).store, () => new Date('2026-11-15T00:00:00Z'));
    await expect(later.publish(CONTRACTOR, KEY, BODY)).resolves.toMatchObject({ replayed: true });
  });

  it('refuses a key reused with a different body', async () => {
    const { store, inserted } = fakeStore({ stored: { requestHash: 'other', body: {} } });
    await expect(service(store).publish(CONTRACTOR, KEY, BODY)).rejects.toEqual(
      problem(409, 'idempotency_key_reused'),
    );
    expect(inserted).toEqual([]);
  });

  it('reports a slot already starting at that time', async () => {
    const { store } = fakeStore({ insertResult: 'slot_exists' });
    await expect(service(store).publish(CONTRACTOR, KEY, BODY)).rejects.toEqual(
      problem(409, 'slot_exists'),
    );
  });

  it.each([
    ['a slot in the past', { startsAt: '2026-11-09T15:00:00Z', endsAt: '2026-11-09T16:00:00Z' }],
    ['a slot that ends before it starts', { startsAt: BODY.endsAt, endsAt: BODY.startsAt }],
    ['a slot that ends as it starts', { startsAt: BODY.startsAt, endsAt: BODY.startsAt }],
    ['a date without a time', { ...BODY, startsAt: '2026-11-14' }],
    ['a time without a zone', { ...BODY, startsAt: '2026-11-14T15:00:00' }],
    ['an impossible date', { ...BODY, startsAt: '2026-13-45T15:00:00Z' }],
    ['a number', { ...BODY, startsAt: 1_800_000_000_000 }],
  ])('refuses %s', async (_name, body) => {
    const { store, inserted } = fakeStore();
    await expect(service(store).publish(CONTRACTOR, KEY, body)).rejects.toEqual(
      problem(422, 'validation_error'),
    );
    expect(inserted).toEqual([]);
  });

  it.each([undefined, 'short', 'has space in it'])('refuses the key %j', async (key) => {
    await expect(service(fakeStore().store).publish(CONTRACTOR, key, BODY)).rejects.toEqual(
      problem(422, 'validation_error'),
    );
  });

  it('lets only contractors publish', async () => {
    await expect(service(fakeStore().store).publish(HOMEOWNER, KEY, BODY)).rejects.toEqual(
      problem(403, 'forbidden'),
    );
  });
});

describe('SlotService ranges', () => {
  it('defaults to the next 14 days', async () => {
    const { store, ranges } = fakeStore();
    await service(store).listOpen(CONTRACTOR_ID, {});
    expect(ranges).toEqual([{ from: NOW, to: new Date(NOW.getTime() + 14 * DAY) }]);
  });

  it('measures the default end from the given start', async () => {
    const { store, ranges } = fakeStore();
    await service(store).listMine(CONTRACTOR, { from: '2026-12-01T00:00:00Z' });
    expect(ranges[0]!.to).toEqual(new Date('2026-12-15T00:00:00Z'));
  });

  it.each([
    ['a range over 31 days', { from: '2026-11-01T00:00:00Z', to: '2026-12-03T00:00:00Z' }],
    ['an end before the start', { from: '2026-11-20T00:00:00Z', to: '2026-11-19T00:00:00Z' }],
    ['a repeated parameter', { from: ['2026-11-20T00:00:00Z', '2026-11-21T00:00:00Z'] }],
    ['a date without a time', { from: '2026-11-20' }],
  ])('refuses %s', async (_name, query) => {
    await expect(service(fakeStore().store).listOpen(CONTRACTOR_ID, query)).rejects.toEqual(
      problem(422, 'validation_error'),
    );
  });

  it('reports an unknown or malformed contractor id as not found', async () => {
    await expect(
      service(fakeStore({ contractorExists: false }).store).listOpen(CONTRACTOR_ID, {}),
    ).rejects.toEqual(problem(404, 'not_found'));
    await expect(service(fakeStore().store).listOpen('me', {})).rejects.toEqual(
      problem(404, 'not_found'),
    );
  });

  it('shows "my slots" to contractors only', async () => {
    await expect(service(fakeStore().store).listMine(HOMEOWNER, {})).rejects.toEqual(
      problem(403, 'forbidden'),
    );
  });
});
