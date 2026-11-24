/** A message the worker owes someone about a booking. */
export type NoticeKind = 'slot_held' | 'hold_undeliverable' | 'hold_expired';

/** Six tries, then the row is dead and a person has to look at it. */
export const MAX_DELIVERY_ATTEMPTS = 6;

/**
 * How long a claimed row stays invisible to other workers. Long enough to send,
 * short enough that a crash is retried on a later tick.
 */
export const DELIVERY_LEASE_MS = 30_000;

const BASE_DELAY_MS = 1_000;
const MAX_DELAY_MS = 60_000;

/**
 * Stable for the life of one notice. The worker sends this same value on every attempt.
 * Mailpit will not collapse those attempts; a provider that honors the header will.
 */
export function noticeIdempotencyKey(kind: NoticeKind, bookingId: string): string {
  return `${kind}:${bookingId}`;
}

/** Exponential backoff plus up to 20% jitter, capped at one minute. `failedAttempts` is 1-based. */
export function retryDelayMs(failedAttempts: number, random: () => number): number {
  const step = Math.max(1, failedAttempts);
  const exponential = Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** (step - 1));
  const jitter = Math.floor(random() * exponential * 0.2);
  return Math.min(MAX_DELAY_MS, exponential + jitter);
}

export interface AlternativeVisit {
  companyName: string;
  startsAt: Date;
}

/** Everything the message needs. The repository loads it; this module does not query. */
export interface NoticeContent {
  kind: NoticeKind;
  idempotencyKey: string;
  recipientEmail: string;
  contractorName: string;
  trade: string;
  taskTitle: string;
  address: string;
  region: string;
  startsAt: Date;
  holdExpiresAt: Date;
  alternatives: AlternativeVisit[];
}

export interface OutboundMessage {
  idempotencyKey: string;
  to: string;
  subject: string;
  text: string;
}

export interface DueNotice {
  id: string;
  bookingId: string;
  kind: NoticeKind;
  idempotencyKey: string;
  /** How many claims this row has had, including the one in progress. */
  attempts: number;
}

export interface Mailer {
  send(message: OutboundMessage): Promise<void>;
}

export interface NotificationStore {
  /**
   * Locks one due notice so no other worker sends it, or returns null when none is due.
   * `onlyBookingId` limits the claim to one booking, the same way the planner can be
   * pointed at one project. The worker leaves it unset.
   */
  claimDue(now: Date, onlyBookingId?: string): Promise<DueNotice | null>;
  /** Null when the booking is gone. */
  loadContent(notice: DueNotice): Promise<NoticeContent | null>;
  markSent(id: string, now: Date): Promise<void>;
  scheduleRetry(id: string, error: string, nextAttemptAt: Date): Promise<void>;
  /**
   * Marks the notice dead for a person to review. A failed `slot_held` notice also enqueues
   * `hold_undeliverable` for the homeowner. Does not change the booking or the slot.
   */
  deadLetter(notice: DueNotice, error: string, now: Date): Promise<void>;
}

const WHEN = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Toronto',
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZoneName: 'short',
});

function when(date: Date): string {
  return WHEN.format(date);
}

/**
 * The words a person reads. Only `hold_expired` says the request is over: the other two are
 * sent while the slot is still held.
 */
export function renderMessage(content: NoticeContent): OutboundMessage {
  const place = `${content.address}, ${content.region}`;
  if (content.kind === 'slot_held') {
    return {
      to: content.recipientEmail,
      idempotencyKey: content.idempotencyKey,
      subject: 'New site visit request',
      text: [
        `${content.contractorName}, a homeowner wants you for ${content.taskTitle} (${content.trade}).`,
        place,
        `Visit time: ${when(content.startsAt)}`,
        `The visit is held until ${when(content.holdExpiresAt)}. Confirm or decline it in Chantier.`,
      ].join('\n'),
    };
  }

  const alternatives =
    content.alternatives.length > 0
      ? content.alternatives.map((visit) => `- ${visit.companyName}, ${when(visit.startsAt)}`).join('\n')
      : 'No other open visits in this region right now.';

  if (content.kind === 'hold_expired') {
    return {
      to: content.recipientEmail,
      idempotencyKey: content.idempotencyKey,
      subject: 'Your site visit request expired',
      text: [
        `${content.contractorName} did not confirm your visit for ${content.taskTitle} by ${when(content.holdExpiresAt)}, so the request has expired.`,
        place,
        'You can book another visit for this task.',
        `Other open ${content.trade} visits in ${content.region}:`,
        alternatives,
      ].join('\n'),
    };
  }

  return {
    to: content.recipientEmail,
    idempotencyKey: content.idempotencyKey,
    subject: 'We could not reach your contractor',
    text: [
      `We could not deliver your request for ${content.taskTitle} with ${content.contractorName}.`,
      place,
      `The visit is still held until ${when(content.holdExpiresAt)}.`,
      `Other open ${content.trade} visits in ${content.region}:`,
      alternatives,
    ].join('\n'),
  };
}

function errorText(error: unknown): string {
  const message = error instanceof Error ? error.message : 'delivery failed';
  return message.slice(0, 500);
}

export interface DispatchCounts {
  sent: number;
  retried: number;
  dead: number;
}

export class NotificationService {
  constructor(
    private readonly store: NotificationStore,
    private readonly mailer: Mailer,
    private readonly random: () => number = Math.random,
  ) {}

  /** Sends up to `limit` due notices. One tick stops early when the queue is empty. */
  async dispatchDue(limit: number, now = new Date(), onlyBookingId?: string): Promise<DispatchCounts> {
    const counts: DispatchCounts = { sent: 0, retried: 0, dead: 0 };
    for (let n = 0; n < limit; n += 1) {
      const outcome = await this.dispatchOne(now, onlyBookingId);
      if (outcome === 'idle') {
        break;
      }
      counts[outcome === 'retry' ? 'retried' : outcome] += 1;
    }
    return counts;
  }

  async dispatchOne(now: Date, onlyBookingId?: string): Promise<'idle' | 'sent' | 'retry' | 'dead'> {
    const notice = await this.store.claimDue(now, onlyBookingId);
    if (!notice) {
      return 'idle';
    }

    let content: NoticeContent | null;
    try {
      content = await this.store.loadContent(notice);
    } catch (error) {
      return this.fail(notice, error, now);
    }
    if (!content) {
      await this.store.deadLetter(notice, 'booking could not be loaded', now);
      return 'dead';
    }

    try {
      await this.mailer.send(renderMessage(content));
    } catch (error) {
      return this.fail(notice, error, now);
    }
    await this.store.markSent(notice.id, now);
    return 'sent';
  }

  private async fail(notice: DueNotice, error: unknown, now: Date): Promise<'retry' | 'dead'> {
    const message = errorText(error);
    if (notice.attempts >= MAX_DELIVERY_ATTEMPTS) {
      await this.store.deadLetter(notice, message, now);
      return 'dead';
    }
    const at = new Date(now.getTime() + retryDelayMs(notice.attempts, this.random));
    await this.store.scheduleRetry(notice.id, message, at);
    return 'retry';
  }
}
