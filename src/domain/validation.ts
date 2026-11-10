import { ProblemError } from './errors.js';
import type { Caller, Role } from './token-service.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IDEMPOTENCY_KEY = /^[\x21-\x7E]{8,128}$/;

export const invalidInput = (detail: string) =>
  new ProblemError(422, 'validation_error', 'Request is not valid', detail);

export const notFound = () => new ProblemError(404, 'not_found', 'Resource not found');

/** The role check is repeated here, not only at the door, so no route can forget it. */
export function requireRole(caller: Caller, role: Role): void {
  if (caller.role !== role) {
    throw new ProblemError(403, 'forbidden', 'This role cannot perform this operation');
  }
}

/** A malformed id in the path cannot name anything, so it is simply not found. */
export function readPathId(value: unknown): string {
  if (typeof value !== 'string' || !UUID.test(value)) {
    throw notFound();
  }
  // Lower case, because Postgres treats upper and lower case UUIDs as the same value.
  return value.toLowerCase();
}

export function readIdempotencyKey(value: unknown): string {
  if (typeof value !== 'string' || !IDEMPOTENCY_KEY.test(value)) {
    throw invalidInput('Idempotency-Key header must be 8 to 128 printable ASCII characters');
  }
  return value;
}

/** A string of bounded length, trimmed. Untrusted input, so the type is checked too. */
export function readText(name: string, value: unknown, min: number, max: number): string {
  const text = typeof value === 'string' ? value.trim() : undefined;
  if (text === undefined || text.length < min || text.length > max) {
    throw invalidInput(`${name} must be a string of ${min} to ${max} characters`);
  }
  return text;
}

export function readChoice(name: string, value: unknown, allowed: readonly string[]): string {
  if (typeof value !== 'string' || !allowed.includes(value)) {
    throw invalidInput(`${name} must be one of: ${allowed.join(', ')}`);
  }
  return value;
}

// RFC 3339 date-time, as OpenAPI's `format: date-time` requires: a date, a time and an offset.
const DATE_TIME =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/i;

/** Rejects "2026-11-10" or "tomorrow": Date.parse would accept them with a guessed time zone. */
export function readDateTime(name: string, value: unknown): Date {
  const date = typeof value === 'string' && DATE_TIME.test(value) ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) {
    throw invalidInput(`${name} must be an RFC 3339 date-time with a time zone`);
  }
  return date;
}
