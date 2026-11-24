import type pg from 'pg';
import type { Bucket, RateLimitStore, TakeResult } from '../domain/rate-limiter.js';

// The bucket after refilling it for the time since it was last touched, capped at capacity.
// clock_timestamp(), not now(): now() is when the statement started, and a statement that
// waited on another request's row lock would then refill from before that request's write.
const REFILLED = `LEAST($3::float8,
  b.tokens + extract(epoch FROM clock_timestamp() - b.refilled_at)::float8 * $4::float8)`;

export class RateLimitRepository implements RateLimitStore {
  constructor(private readonly pool: pg.Pool) {}

  /**
   * One statement refills and spends, so there is no read-then-write gap for two requests
   * to slip through. A caller's first request inserts a full bucket minus one token. After
   * that, ON CONFLICT DO UPDATE takes the row lock, so concurrent requests from one caller
   * queue on it, and each re-evaluates the WHERE against the row the previous one
   * committed. If less than one whole token is left, the WHERE fails, nothing is written
   * and no row comes back: the request is refused.
   */
  async take(callerId: string, bucket: string, { capacity, refillPerSecond }: Bucket): Promise<TakeResult> {
    const params = [callerId, bucket, capacity, refillPerSecond];
    const spent = await this.pool.query<{ tokens: number }>(
      `INSERT INTO rate_limit_buckets AS b (caller_id, bucket, tokens, refilled_at)
       VALUES ($1, $2, $3::float8 - 1, clock_timestamp())
       ON CONFLICT (caller_id, bucket) DO UPDATE
         SET tokens = ${REFILLED} - 1, refilled_at = clock_timestamp()
         WHERE ${REFILLED} >= 1
       RETURNING b.tokens`,
      params,
    );
    if (spent.rowCount === 1) {
      return { allowed: true, tokens: spent.rows[0]!.tokens };
    }

    // Refused. This read only sizes the Retry-After header, so a slightly stale value is fine.
    const { rows } = await this.pool.query<{ tokens: number }>(
      `SELECT ${REFILLED} AS tokens FROM rate_limit_buckets b
       WHERE caller_id = $1 AND bucket = $2`,
      params,
    );
    return { allowed: false, tokens: rows[0]?.tokens ?? 0 };
  }
}
