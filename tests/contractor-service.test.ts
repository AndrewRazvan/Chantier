import { describe, expect, it } from 'vitest';
import {
  ContractorService,
  type Contractor,
  type ContractorQuery,
  type ContractorStore,
} from '../src/domain/contractor-service.js';

const PLUMBER: Contractor = {
  id: '6f1d7c9e-1a0b-4c55-9a51-0c6d2f1b8e77',
  name: 'Plomberie Tremblay',
  trade: 'plumbing',
  regions: ['Laval'],
  languages: ['fr', 'en'],
};

/** Records the query it was given, so tests can check what reached the data layer. */
function fakeStore(result: Contractor[] = [PLUMBER]) {
  const calls: ContractorQuery[] = [];
  const store: ContractorStore = {
    async search(query) {
      calls.push(query);
      return result;
    },
  };
  return { store, calls };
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
