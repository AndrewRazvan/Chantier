import { describe, expect, it } from 'vitest';
import {
  NotificationService,
  retryDelayMs,
  renderMessage,
  type DueNotice,
  type Mailer,
  type NoticeContent,
  type NotificationStore,
  type OutboundMessage,
} from '../src/domain/notification-service.js';

const NOW = new Date('2026-11-22T17:00:00Z');

const CONTENT: NoticeContent = {
  kind: 'slot_held',
  idempotencyKey: 'slot_held:booking-1',
  recipientEmail: 'plumbing@demo.chantier.test',
  contractorName: 'Plomberie Laval',
  trade: 'plumbing',
  taskTitle: 'Rough-in',
  address: '1 rue Test',
  region: 'Laval',
  startsAt: new Date('2026-11-24T15:00:00Z'),
  holdExpiresAt: new Date('2026-11-23T17:00:00Z'),
  alternatives: [
    { companyName: 'Autre Plomberie', startsAt: new Date('2026-11-25T14:00:00Z') },
  ],
};

function notice(overrides: Partial<DueNotice> = {}): DueNotice {
  return {
    id: 'notice-1',
    bookingId: 'booking-1',
    kind: 'slot_held',
    idempotencyKey: 'slot_held:booking-1',
    attempts: 1,
    ...overrides,
  };
}

function scripted(due: DueNotice[], content: NoticeContent | null = CONTENT) {
  const sent: string[] = [];
  const retried: { id: string; error: string; at: Date }[] = [];
  const dead: DueNotice[] = [];
  const store: NotificationStore = {
    async claimDue() {
      return due.shift() ?? null;
    },
    async loadContent() {
      return content;
    },
    async markSent(id) {
      sent.push(id);
    },
    async scheduleRetry(id, error, at) {
      retried.push({ id, error, at });
    },
    async deadLetter(row) {
      dead.push(row);
    },
  };
  return { store, sent, retried, dead };
}

const failingMailer = (): Mailer => ({
  async send() {
    throw new Error('mailpit refused the connection');
  },
});

describe('retryDelayMs', () => {
  it('doubles each failure and adds no jitter when random is zero', () => {
    expect(retryDelayMs(1, () => 0)).toBe(1_000);
    expect(retryDelayMs(2, () => 0)).toBe(2_000);
    expect(retryDelayMs(3, () => 0)).toBe(4_000);
  });

  it('adds up to 20 percent jitter and never passes a minute', () => {
    expect(retryDelayMs(1, () => 0.5)).toBe(1_100);
    expect(retryDelayMs(10, () => 0)).toBe(60_000);
  });
});

describe('renderMessage', () => {
  it('addresses the contractor and carries the stable key', () => {
    const message = renderMessage(CONTENT);
    expect(message.to).toBe('plumbing@demo.chantier.test');
    expect(message.idempotencyKey).toBe('slot_held:booking-1');
    expect(message.subject).toContain('site visit');
    expect(message.text).toContain('Plomberie Laval');
    expect(message.text).toContain('1 rue Test');
    expect(message.text).not.toMatch(/cancel/i);
  });

  it('tells the homeowner which other visits are open', () => {
    const message = renderMessage({ ...CONTENT, kind: 'hold_undeliverable', recipientEmail: 'home@demo.chantier.test' });
    expect(message.to).toBe('home@demo.chantier.test');
    expect(message.text).toContain('Autre Plomberie');
    expect(message.text).not.toMatch(/cancel/i);
  });

  it('says so when no other visit is open', () => {
    const message = renderMessage({ ...CONTENT, kind: 'hold_undeliverable', alternatives: [] });
    expect(message.text).toContain('No other open visits');
  });

  it('tells the homeowner their request expired and lists other visits', () => {
    const message = renderMessage({
      ...CONTENT,
      kind: 'hold_expired',
      idempotencyKey: 'hold_expired:booking-1',
      recipientEmail: 'home@demo.chantier.test',
    });
    expect(message.to).toBe('home@demo.chantier.test');
    expect(message.idempotencyKey).toBe('hold_expired:booking-1');
    expect(message.subject).toMatch(/expired/i);
    expect(message.text).toContain('Plomberie Laval');
    expect(message.text).toContain('Autre Plomberie');
    expect(message.text).not.toMatch(/still held/i);
  });
});

describe('NotificationService', () => {
  it('sends the rendered message and marks that notice sent', async () => {
    const fake = scripted([notice()]);
    const sent: OutboundMessage[] = [];
    const mailer: Mailer = {
      async send(message) {
        sent.push(message);
      },
    };
    const outcome = await new NotificationService(fake.store, mailer).dispatchOne(NOW);
    expect(outcome).toBe('sent');
    expect(sent).toHaveLength(1);
    expect(sent[0]!.idempotencyKey).toBe('slot_held:booking-1');
    expect(fake.sent).toEqual(['notice-1']);
    expect(fake.dead).toHaveLength(0);
  });

  it('schedules a retry with the same notice still unsent', async () => {
    const fake = scripted([notice({ attempts: 2 })]);
    const outcome = await new NotificationService(fake.store, failingMailer(), () => 0).dispatchOne(NOW);
    expect(outcome).toBe('retry');
    expect(fake.sent).toHaveLength(0);
    expect(fake.retried).toEqual([
      {
        id: 'notice-1',
        error: 'mailpit refused the connection',
        at: new Date(NOW.getTime() + 2_000),
      },
    ]);
  });

  it('dead-letters the sixth failure instead of retrying', async () => {
    const row = notice({ attempts: 6 });
    const fake = scripted([row]);
    const outcome = await new NotificationService(fake.store, failingMailer(), () => 0).dispatchOne(NOW);
    expect(outcome).toBe('dead');
    expect(fake.dead).toEqual([row]);
    expect(fake.retried).toHaveLength(0);
    expect(fake.sent).toHaveLength(0);
  });

  it('dead-letters a notice whose booking can no longer be read', async () => {
    const row = notice();
    const fake = scripted([row], null);
    const mailer: Mailer = {
      async send() {
        throw new Error('should not send');
      },
    };
    expect(await new NotificationService(fake.store, mailer).dispatchOne(NOW)).toBe('dead');
    expect(fake.dead).toEqual([row]);
  });

  it('stops when nothing is due', async () => {
    const fake = scripted([]);
    const result = await new NotificationService(fake.store, failingMailer()).dispatchDue(5, NOW);
    expect(result).toEqual({ sent: 0, retried: 0, dead: 0 });
  });

  it('counts a tick of mixed outcomes and does not pass the limit', async () => {
    const fake = scripted([
      notice({ id: 'a', attempts: 1 }),
      notice({ id: 'b', attempts: 6 }),
      notice({ id: 'c', attempts: 1 }),
    ]);
    let calls = 0;
    const mailer: Mailer = {
      async send() {
        calls += 1;
        if (calls === 1) {
          return;
        }
        throw new Error('down');
      },
    };
    const result = await new NotificationService(fake.store, mailer, () => 0).dispatchDue(2, NOW);
    expect(result).toEqual({ sent: 1, retried: 0, dead: 1 });
    expect(fake.sent).toEqual(['a']);
    expect(fake.dead.map((row) => row.id)).toEqual(['b']);
  });
});
