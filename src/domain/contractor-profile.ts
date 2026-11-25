import { LANGUAGE_CODE, MAX_LANGUAGES, REGIONS, TRADES } from './catalog.js';
import { ProblemError } from './errors.js';

/** A contractor's company profile, as the contract shows it. */
export interface ContractorProfile {
  companyName: string;
  /** The main trade. Always the first of `trades`. */
  trade: string;
  /** Every trade the company offers, main trade first. Since 0.4.0. */
  trades: string[];
  regions: string[];
  /** ISO 639-1 codes. Since 0.3.0; empty when not stated. */
  languages: string[];
}

const invalidInput = (detail: string) =>
  new ProblemError(422, 'validation_error', 'Request is not valid', detail);

/** Each check below takes the raw value from a request body, so every value is untrusted. */

export function readTrades(name: string, value: unknown): string[] {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    !value.every((trade) => typeof trade === 'string' && TRADES.includes(trade))
  ) {
    throw invalidInput(`${name} must list at least one of: ${TRADES.join(', ')}`);
  }
  return [...new Set<string>(value)];
}

export function readRegions(name: string, value: unknown): string[] {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    !value.every((region) => typeof region === 'string' && REGIONS.includes(region))
  ) {
    throw invalidInput(`${name} must list at least one of: ${REGIONS.join(', ')}`);
  }
  return [...new Set<string>(value)];
}

export function readLanguages(name: string, value: unknown): string[] {
  if (
    !Array.isArray(value) ||
    value.length > MAX_LANGUAGES ||
    !value.every((code) => typeof code === 'string' && LANGUAGE_CODE.test(code))
  ) {
    throw invalidInput(`${name} must list at most ${MAX_LANGUAGES} two-letter ISO 639-1 codes, such as fr`);
  }
  return [...new Set<string>(value)];
}

/** The profile a contractor registers with. `trades` and `languages` are optional. */
export function readNewProfile(value: unknown): ContractorProfile {
  const { companyName, trade, trades, regions, languages } = (value ?? {}) as Record<string, unknown>;
  const name = typeof companyName === 'string' ? companyName.trim() : '';
  if (name.length < 2 || name.length > 120) {
    throw invalidInput('contractor.companyName must be 2 to 120 characters');
  }
  if (typeof trade !== 'string' || !TRADES.includes(trade)) {
    throw invalidInput(`contractor.trade must be one of: ${TRADES.join(', ')}`);
  }
  // A 0.3.0 client sends only `trade`; a newer one may list more. The main trade comes first.
  const others = trades === undefined ? [] : readTrades('contractor.trades', trades);
  return {
    companyName: name,
    trade,
    trades: [...new Set([trade, ...others])],
    regions: readRegions('contractor.regions', regions),
    // Optional since 0.3.0, so a 0.2.0 client that never sends it still registers.
    languages: languages === undefined ? [] : readLanguages('contractor.languages', languages),
  };
}

/** What `PATCH /v1/contractors/me` may change. A field left out stays as it is. */
export interface ProfileChanges {
  trades?: string[];
  regions?: string[];
  languages?: string[];
}

const CHANGEABLE = ['trades', 'regions', 'languages'];

export function readProfileChanges(value: unknown): ProfileChanges {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw invalidInput('the body must be an object');
  }
  const fields = Object.keys(value);
  const unknown = fields.filter((field) => !CHANGEABLE.includes(field));
  if (unknown.length > 0) {
    throw invalidInput(`only ${CHANGEABLE.join(', ')} can be changed, not ${unknown.join(', ')}`);
  }
  if (fields.length === 0) {
    throw invalidInput(`send at least one of: ${CHANGEABLE.join(', ')}`);
  }
  const { trades, regions, languages } = value as Record<string, unknown>;
  return {
    ...(trades !== undefined ? { trades: readTrades('trades', trades) } : {}),
    ...(regions !== undefined ? { regions: readRegions('regions', regions) } : {}),
    ...(languages !== undefined ? { languages: readLanguages('languages', languages) } : {}),
  };
}
