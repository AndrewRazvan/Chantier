-- Up Migration
CREATE TABLE contractors (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL UNIQUE REFERENCES users (id) ON DELETE CASCADE,
  company_name text NOT NULL,
  trade        text NOT NULL,
  regions      text[] NOT NULL CHECK (cardinality(regions) > 0),
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX contractors_trade_idx ON contractors (trade);

-- Down Migration
DROP TABLE contractors;
