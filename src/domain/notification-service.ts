/** A message the worker owes someone about a booking. */
export type NoticeKind = 'slot_held' | 'hold_undeliverable';

/**
 * Stable for the life of one notice. The worker sends this same value on every attempt.
 * Mailpit will not collapse those attempts; a provider that honors the header will.
 */
export function noticeIdempotencyKey(kind: NoticeKind, bookingId: string): string {
  return `${kind}:${bookingId}`;
}
