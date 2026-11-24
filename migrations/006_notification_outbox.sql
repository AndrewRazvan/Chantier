-- Up Migration

-- One row per message the worker owes someone. It is inserted in the same transaction as
-- the booking it describes, so a rolled-back hold leaves nothing to send. Mailpit does
-- not dedupe, so idempotency_key is chosen once and sent again on every attempt.
-- A dead row stays here for a person to look at; this table does not release the slot.
CREATE TYPE notification_kind AS ENUM ('slot_held', 'hold_undeliverable');
CREATE TYPE notification_status AS ENUM ('pending', 'sent', 'dead');

CREATE TABLE notification_outbox (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id       uuid NOT NULL REFERENCES bookings (id) ON DELETE CASCADE,
  kind             notification_kind NOT NULL,
  idempotency_key  text NOT NULL UNIQUE,
  status           notification_status NOT NULL DEFAULT 'pending',
  attempts         integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 6),
  next_attempt_at  timestamptz NOT NULL DEFAULT now(),
  last_error       text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  sent_at          timestamptz,
  UNIQUE (booking_id, kind)
);

CREATE INDEX notification_outbox_due_idx ON notification_outbox (next_attempt_at, id)
  WHERE status = 'pending';

-- Down Migration
DROP TABLE notification_outbox;
DROP TYPE notification_status;
DROP TYPE notification_kind;
