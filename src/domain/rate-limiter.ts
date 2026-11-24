import type { Caller } from './token-service.js';

/** The operations that are rate limited. Each has its own bucket per caller. */
export type RateLimitedOperation = 'create_project' | 'create_booking';

/** `perMinute` requests per minute on average, and up to `perMinute` at once. */
export interface RateLimitPolicy {
  perMinute: number;
}

export interface Bucket {
  /** The bucket's maximum, and what a caller's first request starts from. */
  capacity: number;
  refillPerSecond: number;
}

export interface TakeResult {
  allowed: boolean;
  /** Tokens in the bucket after this request, possibly fractional. Below 1 when refused. */
  tokens: number;
}

export interface RateLimitStore {
  /** Refills the caller's bucket and spends one token if a whole one is there, atomically. */
  take(callerId: string, bucket: string, limits: Bucket): Promise<TakeResult>;
}

export type RateLimitDecision = { allowed: true } | { allowed: false; retryAfterSeconds: number };

/**
 * Per-caller token buckets (course chapter 12). The bucket is keyed by the authenticated
 * user id from the verified token, never by anything the caller sends, so a caller cannot
 * dodge the limit or spend someone else's tokens.
 */
export class RateLimiter {
  constructor(
    private readonly store: RateLimitStore,
    private readonly policies: Record<RateLimitedOperation, RateLimitPolicy>,
  ) {
    for (const [operation, { perMinute }] of Object.entries(policies)) {
      if (!Number.isInteger(perMinute) || perMinute < 1) {
        throw new Error(`Rate limit for ${operation} must be a positive whole number per minute`);
      }
    }
  }

  async take(caller: Caller, operation: RateLimitedOperation): Promise<RateLimitDecision> {
    const { perMinute } = this.policies[operation];
    const { allowed, tokens } = await this.store.take(caller.id, operation, {
      capacity: perMinute,
      refillPerSecond: perMinute / 60,
    });
    if (allowed) {
      return { allowed: true };
    }
    // Time until the bucket holds one whole token again, rounded up so waiting that long is
    // enough. Multiplying before dividing keeps 3 from becoming 3.0000000000000004, then 4.
    // Never 0: the contract says at least 1.
    const retryAfterSeconds = Math.max(1, Math.ceil(((1 - tokens) * 60) / perMinute));
    return { allowed: false, retryAfterSeconds };
  }
}
