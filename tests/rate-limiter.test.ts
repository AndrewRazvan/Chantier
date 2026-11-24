import { describe, expect, it } from 'vitest';
import {
  type Bucket,
  RateLimiter,
  type RateLimitStore,
  type TakeResult,
} from '../src/domain/rate-limiter.js';

const homeowner = { id: 'user-1', role: 'homeowner' as const };
const policies = { create_project: { perMinute: 5 }, create_booking: { perMinute: 10 } };

function storeReturning(result: TakeResult) {
  const calls: { callerId: string; bucket: string; limits: Bucket }[] = [];
  const store: RateLimitStore = {
    take: async (callerId, bucket, limits) => {
      calls.push({ callerId, bucket, limits });
      return result;
    },
  };
  return { store, calls };
}

describe('RateLimiter', () => {
  it('keys the bucket by the caller id and operation, sized from the policy', async () => {
    const { store, calls } = storeReturning({ allowed: true, tokens: 9 });
    await new RateLimiter(store, policies).take(homeowner, 'create_booking');
    expect(calls).toEqual([
      { callerId: 'user-1', bucket: 'create_booking', limits: { capacity: 10, refillPerSecond: 10 / 60 } },
    ]);
  });

  it('allows when the store spent a token', async () => {
    const { store } = storeReturning({ allowed: true, tokens: 0 });
    expect(await new RateLimiter(store, policies).take(homeowner, 'create_project')).toEqual({
      allowed: true,
    });
  });

  it('says how long until one whole token is back', async () => {
    // 10 per minute refills one token every 6 seconds; 0.5 tokens left means 3 seconds.
    const { store } = storeReturning({ allowed: false, tokens: 0.5 });
    expect(await new RateLimiter(store, policies).take(homeowner, 'create_booking')).toEqual({
      allowed: false,
      retryAfterSeconds: 3,
    });
  });

  it('rounds the wait up, so a client that waits exactly that long gets through', async () => {
    // 5 per minute refills one token every 12 seconds; 0.1 tokens left means 10.8 seconds.
    const { store } = storeReturning({ allowed: false, tokens: 0.1 });
    const decision = await new RateLimiter(store, policies).take(homeowner, 'create_project');
    expect(decision).toEqual({ allowed: false, retryAfterSeconds: 11 });
  });

  it('never answers Retry-After 0', async () => {
    const { store } = storeReturning({ allowed: false, tokens: 0.9999 });
    const decision = await new RateLimiter(
      store,
      { ...policies, create_booking: { perMinute: 600 } },
    ).take(homeowner, 'create_booking');
    expect(decision).toEqual({ allowed: false, retryAfterSeconds: 1 });
  });

  it('refuses a policy that would never allow a request', () => {
    const { store } = storeReturning({ allowed: true, tokens: 0 });
    expect(() => new RateLimiter(store, { ...policies, create_project: { perMinute: 0 } })).toThrow();
    expect(() => new RateLimiter(store, { ...policies, create_project: { perMinute: 1.5 } })).toThrow();
  });
});
