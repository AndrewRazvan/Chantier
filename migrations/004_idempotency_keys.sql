-- Up Migration

-- One row per (caller, key). The row is inserted first, in the same transaction as the
-- work it protects, so a duplicate request waits on the primary key until the first
-- one commits or rolls back. The response columns are filled in before that commit.
CREATE TABLE idempotency_keys (
  caller_id       uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  key             text NOT NULL CHECK (length(key) BETWEEN 8 AND 128),
  request_hash    text NOT NULL,
  response_status integer,
  response_body   jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (caller_id, key)
);

-- Down Migration
DROP TABLE idempotency_keys;
