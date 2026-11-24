import { describe, expect, it } from 'vitest';
import {
  type ExpiredHold,
  HoldExpiryService,
  type HoldExpiryStore,
  type HoldExpiryTransaction,
} from '../src/domain/hold-expiry-service.js';

const NOW = new Date('2030-06-01T12:00:00Z');

/** A store holding `holds` in order, recording every step and whether each transaction committed. */
function fakeStore(holds: ExpiredHold[], { slotHeld = true } = {}) {
  const steps: string[] = [];
  const outcomes: ('commit' | 'rollback')[] = [];
  const queue = [...holds];
  const tx: HoldExpiryTransaction = {
    expireNextHold: async (now) => {
      steps.push(`expire@${now.toISOString()}`);
      return queue.shift() ?? null;
    },
    releaseSlot: async (slotId) => {
      steps.push(`release ${slotId}`);
      return slotHeld;
    },
    closePendingNotices: async (bookingId, reason) => {
      steps.push(`close ${bookingId}: ${reason}`);
      return 1;
    },
    enqueueHoldExpired: async (bookingId) => {
      steps.push(`notify ${bookingId}`);
    },
  };
  const store: HoldExpiryStore = {
    transaction: async (work) => {
      try {
        const result = await work(tx);
        outcomes.push('commit');
        return result;
      } catch (error) {
        outcomes.push('rollback');
        throw error;
      }
    },
  };
  return { store, steps, outcomes };
}

describe('HoldExpiryService', () => {
  it('expires the booking, releases its slot, closes its notices and tells the homeowner', async () => {
    const { store, steps, outcomes } = fakeStore([{ bookingId: 'b1', slotId: 's1' }]);
    expect(await new HoldExpiryService(store).expireOne(NOW)).toEqual({ bookingId: 'b1', slotId: 's1' });
    expect(steps).toEqual([
      `expire@${NOW.toISOString()}`,
      'release s1',
      'close b1: hold expired before delivery',
      'notify b1',
    ]);
    expect(outcomes).toEqual(['commit']);
  });

  it('does nothing when no hold has run out', async () => {
    const { store, steps } = fakeStore([]);
    expect(await new HoldExpiryService(store).expireDue(10, NOW)).toBe(0);
    expect(steps).toEqual([`expire@${NOW.toISOString()}`]);
  });

  it('rolls everything back when the slot was not held', async () => {
    const { store, steps, outcomes } = fakeStore([{ bookingId: 'b1', slotId: 's1' }], { slotHeld: false });
    await expect(new HoldExpiryService(store).expireOne(NOW)).rejects.toThrow(/not held/);
    expect(steps).not.toContain('notify b1');
    expect(outcomes).toEqual(['rollback']);
  });

  it('expires one hold per transaction, up to the limit', async () => {
    const holds = ['1', '2', '3'].map((n) => ({ bookingId: `b${n}`, slotId: `s${n}` }));
    const { store, outcomes } = fakeStore(holds);
    expect(await new HoldExpiryService(store).expireDue(2, NOW)).toBe(2);
    expect(outcomes).toEqual(['commit', 'commit']);
  });

  it('stops early once the queue is empty', async () => {
    const { store } = fakeStore([{ bookingId: 'b1', slotId: 's1' }]);
    expect(await new HoldExpiryService(store).expireDue(10, NOW)).toBe(1);
  });
});
