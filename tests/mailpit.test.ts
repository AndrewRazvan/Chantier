import { describe, expect, it } from 'vitest';
import { MailpitMailer } from '../src/worker/mailpit.js';

describe('MailpitMailer', () => {
  it('posts the idempotency key as a header Mailpit will store but not dedupe', async () => {
    const calls: { url: string; body: Record<string, unknown> }[] = [];
    const mailer = new MailpitMailer('http://mailpit:8025', async (url, init) => {
      calls.push({ url: String(url), body: JSON.parse(String(init?.body)) });
      return new Response('{"ID":"1"}', { status: 200 });
    });

    await mailer.send({
      to: 'plumbing@demo.chantier.test',
      subject: 'Site visit requested',
      text: 'A homeowner is waiting.',
      idempotencyKey: 'slot_held:booking-1',
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('http://mailpit:8025/api/v1/send');
    expect(calls[0]!.body).toMatchObject({
      To: [{ Email: 'plumbing@demo.chantier.test' }],
      Subject: 'Site visit requested',
      Text: 'A homeowner is waiting.',
      Headers: {
        'Idempotency-Key': 'slot_held:booking-1',
        'Message-ID': '<slot_held.booking-1@chantier.test>',
      },
    });
  });

  it('throws when Mailpit rejects the message, so the worker can retry', async () => {
    const mailer = new MailpitMailer('http://mailpit:8025', async () => new Response('no', { status: 500 }));
    await expect(
      mailer.send({ to: 'a@b.test', subject: 's', text: 't', idempotencyKey: 'slot_held:b' }),
    ).rejects.toThrow(/500/);
  });
});
