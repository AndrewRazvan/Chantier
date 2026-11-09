import { REGIONS, TRADES } from './catalog.js';
import { ProblemError } from './errors.js';

export interface Contractor {
  id: string;
  name: string;
  trade: string;
  regions: string[];
}

/** A validated search. A null filter means "any". */
export interface ContractorQuery {
  trade: string | null;
  region: string | null;
  limit: number;
}

export interface ContractorStore {
  search(query: ContractorQuery): Promise<Contractor[]>;
}

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;
const WHOLE_NUMBER = /^\d+$/;

const invalidQuery = (detail: string) =>
  new ProblemError(422, 'validation_error', 'Request is not valid', detail);

/** An absent filter is allowed; anything else must be one of the allowed values. */
function readChoice(name: string, value: unknown, allowed: readonly string[]): string | null {
  if (value === undefined) {
    return null;
  }
  if (typeof value !== 'string' || !allowed.includes(value)) {
    throw invalidQuery(`${name} must be one of: ${allowed.join(', ')}`);
  }
  return value;
}

function readLimit(value: unknown): number {
  if (value === undefined) {
    return DEFAULT_LIMIT;
  }
  const limit = typeof value === 'string' && WHOLE_NUMBER.test(value) ? Number(value) : NaN;
  if (!(limit >= 1 && limit <= MAX_LIMIT)) {
    throw invalidQuery(`limit must be a whole number from 1 to ${MAX_LIMIT}`);
  }
  return limit;
}

export class ContractorService {
  constructor(private readonly store: ContractorStore) {}

  /** Public search. `query` is the raw query string, so every field is untrusted. */
  async search(query: unknown): Promise<Contractor[]> {
    const { trade, region, limit } = (query ?? {}) as Record<string, unknown>;
    return this.store.search({
      trade: readChoice('trade', trade, TRADES),
      region: readChoice('region', region, REGIONS),
      limit: readLimit(limit),
    });
  }
}
