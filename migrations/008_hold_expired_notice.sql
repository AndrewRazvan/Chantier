-- Up Migration

-- Sent to the homeowner when the hold-expiry sweeper expires their booking and releases
-- the slot, with other open visits for the same trade and region.
ALTER TYPE notification_kind ADD VALUE 'hold_expired';

-- Down Migration
-- Postgres cannot drop a value from an enum. Remove the rows that use it; the value stays.
DELETE FROM notification_outbox WHERE kind = 'hold_expired';
