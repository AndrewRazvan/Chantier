/** A booking the sweeper has just expired, and the slot it was holding. */
export interface ExpiredHold {
  bookingId: string;
  slotId: string;
}

export interface HoldExpiryTransaction {
  /**
   * Expires one pending booking whose hold ran out by `now`, or returns null when there is
   * none. Bookings another worker or a confirm is touching are skipped, not waited on.
   * `onlyBookingIds` limits it to those bookings, the way the planner and the notifier can
   * be pointed at one row. The worker leaves it unset.
   */
  expireNextHold(now: Date, onlyBookingIds?: string[]): Promise<ExpiredHold | null>;
  /** `held` to `open`. False if the slot was not held. */
  releaseSlot(slotId: string): Promise<boolean>;
  /** Stops the booking's undelivered notices, which describe a hold that no longer exists. */
  closePendingNotices(bookingId: string, reason: string): Promise<number>;
  enqueueHoldExpired(bookingId: string): Promise<void>;
}

export interface HoldExpiryStore {
  /** Commits when `work` resolves and rolls back when it throws. */
  transaction<T>(work: (tx: HoldExpiryTransaction) => Promise<T>): Promise<T>;
}

/**
 * Compensation for a hold nobody answered, usually because the contractor never got the
 * notice. Each expiry is one transaction: the booking, its slot, its outbox rows and the
 * homeowner's notice change together or not at all, so a crash halfway leaves the booking
 * pending for the next tick.
 *
 * It races confirm and decline safely: all three change a booking only from
 * `pending_confirmation`, under the booking's row lock, so exactly one of them wins.
 */
export class HoldExpiryService {
  constructor(private readonly store: HoldExpiryStore) {}

  /** Expires up to `limit` holds. Stops early when none is left. */
  async expireDue(limit: number, now = new Date(), onlyBookingIds?: string[]): Promise<number> {
    let expired = 0;
    while (expired < limit && (await this.expireOne(now, onlyBookingIds))) {
      expired += 1;
    }
    return expired;
  }

  expireOne(now: Date, onlyBookingIds?: string[]): Promise<ExpiredHold | null> {
    return this.store.transaction(async (tx) => {
      const hold = await tx.expireNextHold(now, onlyBookingIds);
      if (!hold) {
        return null;
      }
      // A pending booking always holds its slot. If not, something else is wrong: roll back
      // rather than expire a booking whose slot we cannot account for.
      if (!(await tx.releaseSlot(hold.slotId))) {
        throw new Error(`slot ${hold.slotId} of pending booking ${hold.bookingId} was not held`);
      }
      await tx.closePendingNotices(hold.bookingId, 'hold expired before delivery');
      await tx.enqueueHoldExpired(hold.bookingId);
      return hold;
    });
  }
}
