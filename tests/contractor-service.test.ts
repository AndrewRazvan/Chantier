import { describe, expect, it } from 'vitest';
import {
  ContractorService,
  type Contractor,
  type ContractorQuery,
  type ContractorStore,
} from '../src/domain/contractor-service.js';
import type { ProfileChanges } from '../src/domain/contractor-profile.js';

const PLUMBER: Contractor = {
  id: '6f1d7c9e-1a0b-4c55-9a51-0c6d2f1b8e77',
  name: 'Plomberie Tremblay',
  trade: 'plumbing',
  trades: ['plumbing'],
  regions: ['Laval'],
  languages: ['fr', 'en'],
};

/** Records the query it was given, so tests can check what reached the data layer. */
function fakeStore(result: Contractor[] = [PLUMBER]) {
  const calls: ContractorQuery[] = [];
  const updates: { userId: string; changes: ProfileChanges }[] = [];
  const store: ContractorStore = {
    async search(query) {
      calls.push(query);
      return result;
    },
    async updateProfile(userId, changes) {
      updates.push({ userId, changes });
      return { companyName: 'Plomberie Tremblay', trade: 'plumbing', trades: ['plumbing'], regions: ['Laval'], languages: [] };
    },
  };
  return { store, calls, updates };
}

async function expectValidationError(query: Record<string, unknown>) {
  const { store, calls } = fakeStore();
  await expect(new ContractorService(store).search(query)).rejects.toMatchObject({
    status: 422,
    code: 'validation_error',
  });
  expect(calls).toHaveLength(0);
}

describe('contractor search', () => {
  it('passes trade, region and the default limit to the store', async () => {
    const { store, calls } = fakeStore();
    const result = await new ContractorService(store).search({ trade: 'plumbing', region: 'Laval' });
    expect(result).toEqual([PLUMBER]);
    expect(calls).toEqual([{ trade: 'plumbing', region: 'Laval', language: null, limit: 50 }]);
  });

  it('treats missing filters as no filter', async () => {
    const { store, calls } = fakeStore();
    await new ContractorService(store).search({});
    expect(calls).toEqual([{ trade: null, region: null, language: null, limit: 50 }]);
  });

  it('accepts a limit between 1 and 100', async () => {
    const { store, calls } = fakeStore();
    const service = new ContractorService(store);
    await service.search({ limit: '1' });
    await service.search({ limit: '100' });
    expect(calls.map((call) => call.limit)).toEqual([1, 100]);
  });

  it('passes a language filter through (0.3.0)', async () => {
    const { store, calls } = fakeStore();
    await new ContractorService(store).search({ trade: 'plumbing', language: 'fr' });
    expect(calls[0]!.language).toBe('fr');
  });

  it.each(['FR', 'fra', 'f', '', 'f1', ' fr'])('rejects language=%j', (language) =>
    expectValidationError({ language }),
  );

  it('rejects a repeated language', () => expectValidationError({ language: ['fr', 'en'] }));

  it('rejects an unknown trade', () => expectValidationError({ trade: 'astrology' }));

  it('rejects an empty trade', () => expectValidationError({ trade: '' }));

  it('rejects an unknown region', () => expectValidationError({ region: 'Toronto' }));

  it('rejects a repeated parameter', () =>
    expectValidationError({ trade: ['plumbing', 'electrical'] }));

  it.each(['0', '101', 'abc', '1.5', '-3', ' 5'])('rejects limit=%j', (limit) =>
    expectValidationError({ limit }),
  );
});

describe('changing a contractor profile (0.4.0)', () => {
  const contractor = { id: 'user-7', role: 'contractor' as const };

  it('changes only the caller’s own profile, with the fields sent', async () => {
    const { store, updates } = fakeStore();
    await new ContractorService(store).updateProfile(contractor, { trades: ['painting', 'finishing', 'painting'] });
    expect(updates).toEqual([{ userId: 'user-7', changes: { trades: ['painting', 'finishing'] } }]);
  });

  it('passes regions and languages through when sent', async () => {
    const { store, updates } = fakeStore();
    await new ContractorService(store).updateProfile(contractor, { regions: ['Laval'], languages: [] });
    expect(updates[0]!.changes).toEqual({ regions: ['Laval'], languages: [] });
  });

  it('refuses a homeowner with 403', async () => {
    const { store, updates } = fakeStore();
    await expect(
      new ContractorService(store).updateProfile({ id: 'h', role: 'homeowner' }, { trades: ['painting'] }),
    ).rejects.toMatchObject({ status: 403, code: 'forbidden' });
    expect(updates).toEqual([]);
  });

  it.each([
    ['an empty body', {}],
    ['not an object', ['painting']],
    ['an unknown field', { companyName: 'New name' }],
    ['no trades', { trades: [] }],
    ['an unknown trade', { trades: ['roofing'] }],
    ['no regions', { regions: [] }],
    ['an unknown region', { regions: ['Toronto'] }],
    ['a malformed language', { languages: ['FR'] }],
  ])('refuses %s with 422', async (_, body) => {
    const { store, updates } = fakeStore();
    await expect(new ContractorService(store).updateProfile(contractor, body)).rejects.toMatchObject({
      status: 422,
      code: 'validation_error',
    });
    expect(updates).toEqual([]);
  });
});
