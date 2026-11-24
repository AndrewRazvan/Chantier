import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { RateLimitRepository } from '../src/data/rate-limit-repository.js';

// Needs a migrated Postgres, like the other integration tests.
const url = process.env.TEST_DATABASE_URL;
const EMAIL_DOMAIN = 'rate-limit-test.chantier.invalid';
// 10 per minute: one token every 6 seconds, up to 10 at once.
const LIMITS = { capacity: 10, refillPerSecond: 10 / 60 };

describe.skipIf(!url)('rate limit buckets against Postgres', () => {
  // Enough connections that the concurrent requests below really run at the same time.
  const pool = new pg.Pool({ connectionString: url, max: 30 });
  const store = new RateLimitRepository(pool);

  afterAll(async () => {
    await pool.query(`DELETE FROM users WHERE email LIKE $1`, [`%@${EMAIL_DOMAIN}`]);
    await pool.end();
  });

  async function newCaller(): Promise<string> {
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO users (email, password_hash, role) VALUES ($1, 'x', 'homeowner') RETURNING id`,
      [`${randomUUID()}@${EMAIL_DOMAIN}`],
    );
    return rows[0]!.id;
  }

  /** Pretends the bucket was last touched `seconds` earlier than it was. */
  const rewind = (callerId: string, seconds: number) =>
    pool.query(
      `UPDATE rate_limit_buckets SET refilled_at = refilled_at - make_interval(secs => $2)
       WHERE caller_id = $1`,
      [callerId, seconds],
    );

  const takeMany = async (callerId: string, count: number, bucket = 'create_booking') => {
    const results = [];
    for (let i = 0; i < count; i++) {
      results.push(await store.take(callerId, bucket, LIMITS));
    }
    return results.map((result) => result.allowed);
  };

  it('allows a full burst, then refuses with less than one token left', async () => {
    const caller = await newCaller();
    expect(await takeMany(caller, 10)).toEqual(Array(10).fill(true));
    const refused = await store.take(caller, 'create_booking', LIMITS);
    expect(refused.allowed).toBe(false);
    expect(refused.tokens).toBeGreaterThanOrEqual(0);
    expect(refused.tokens).toBeLessThan(1);
  });

  it('lets exactly the burst through when 30 requests arrive at once', async () => {
    const caller = await newCaller();
    const results = await Promise.all(
      Array.from({ length: 30 }, () => store.take(caller, 'create_booking', LIMITS)),
    );
    expect(results.filter((result) => result.allowed)).toHaveLength(10);
    const { rows } = await pool.query(`SELECT tokens FROM rate_limit_buckets WHERE caller_id = $1`, [
      caller,
    ]);
    expect(rows[0].tokens).toBeLessThan(1);
  });

  it('refills one token per 6 seconds', async () => {
    const caller = await newCaller();
    await takeMany(caller, 10);
    await rewind(caller, 6);
    expect(await takeMany(caller, 2)).toEqual([true, false]);
  });

  it('never refills past capacity, however long the caller was away', async () => {
    const caller = await newCaller();
    await takeMany(caller, 1);
    await rewind(caller, 3600);
    expect(await takeMany(caller, 11)).toEqual([...Array(10).fill(true), false]);
  });

  it('keeps callers and operations apart', async () => {
    const [noisy, quiet] = [await newCaller(), await newCaller()];
    await takeMany(noisy, 10);
    expect((await store.take(noisy, 'create_booking', LIMITS)).allowed).toBe(false);
    expect((await store.take(noisy, 'create_project', LIMITS)).allowed).toBe(true);
    expect((await store.take(quiet, 'create_booking', LIMITS)).allowed).toBe(true);
  });
});
