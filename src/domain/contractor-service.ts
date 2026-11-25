import { LANGUAGE_CODE, REGIONS, TRADES } from './catalog.js';
import { readProfileChanges, type ContractorProfile, type ProfileChanges } from './contractor-profile.js';
import { ProblemError } from './errors.js';
import type { Caller } from './token-service.js';

export interface Contractor {
  id: string;
  name: string;
  /** The main trade. */
  trade: string;
  /** Every trade the contractor offers, main trade first. Since 0.4.0. */
  trades: string[];
  regions: string[];
  /** ISO 639-1 codes. Empty when the contractor has not said. */
  languages: string[];
}

/** A validated search. A null filter means "any". */
export interface ContractorQuery {
  trade: string | null;
  region: string | null;
  language: string | null;
  limit: number;
}

export interface ContractorStore {
  search(query: ContractorQuery): Promise<Contractor[]>;
  /**
   * Applies the changes to the profile of the contractor with this user id, in one
   * statement, and returns the result. Null when the user has no contractor profile.
   */
  updateProfile(userId: string, changes: ProfileChanges): Promise<ContractorProfile | null>;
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

function readLanguage(value: unknown): string | null {
  if (value === undefined) {
    return null;
  }
  if (typeof value !== 'string' || !LANGUAGE_CODE.test(value)) {
    throw invalidQuery('language must be a two-letter ISO 639-1 code, such as fr or en');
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
    const { trade, region, language, limit } = (query ?? {}) as Record<string, unknown>;
    return this.store.search({
      trade: readChoice('trade', trade, TRADES),
      region: readChoice('region', region, REGIONS),
      language: readLanguage(language),
      limit: readLimit(limit),
    });
  }

  /**
   * A contractor changes their own trades, regions or languages. There is no contractor id
   * in the request: the profile is the caller's, found from the verified token, so nobody
   * can change someone else's.
   */
  async updateProfile(caller: Caller, body: unknown): Promise<ContractorProfile> {
    if (caller.role !== 'contractor') {
      throw new ProblemError(403, 'forbidden', 'This role cannot perform this operation');
    }
    const profile = await this.store.updateProfile(caller.id, readProfileChanges(body));
    if (!profile) {
      throw new ProblemError(404, 'not_found', 'Resource not found');
    }
    return profile;
  }
}
