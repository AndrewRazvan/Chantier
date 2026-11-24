-- Up Migration

-- One token bucket per caller and operation, such as 'create_booking'. Each request
-- refills the bucket for the time since `refilled_at`, then spends one token. Keeping the
-- state in Postgres means every API instance enforces the same limit, and a restart does
-- not hand everyone a fresh bucket.
CREATE TABLE rate_limit_buckets (
  caller_id   uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  bucket      text NOT NULL,
  tokens      double precision NOT NULL CHECK (tokens >= 0),
  refilled_at timestamptz NOT NULL,
  PRIMARY KEY (caller_id, bucket)
);

-- Down Migration
DROP TABLE rate_limit_buckets;
