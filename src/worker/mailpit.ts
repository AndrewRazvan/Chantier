import type { Mailer, OutboundMessage } from '../domain/notification-service.js';

type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

/**
 * Posts one message to Mailpit's HTTP API. The Idempotency-Key header is the same on
 * every retry of a notice. Mailpit stores the header and will not dedupe on it; the
 * outbox claim is what stops two workers sending together.
 */
export class MailpitMailer implements Mailer {
  constructor(
    private readonly baseUrl: string,
    private readonly fetchImpl: FetchLike = fetch,
  ) {}

  async send(message: OutboundMessage): Promise<void> {
    const response = await this.fetchImpl(new URL('/api/v1/send', this.baseUrl), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        From: { Email: 'noreply@chantier.test', Name: 'Chantier' },
        To: [{ Email: message.to }],
        Subject: message.subject,
        Text: message.text,
        // Mailpit 1.27 decodes Headers as map[string]string. An array value is a 400
        // and the message is never stored, so a retry would fail the same way.
        Headers: {
          'Idempotency-Key': message.idempotencyKey,
          'Message-ID': `<${message.idempotencyKey.replaceAll(':', '.')}@chantier.test>`,
        },
      }),
    });
    if (!response.ok) {
      throw new Error(`mailpit rejected the message (${response.status})`);
    }
  }
}
