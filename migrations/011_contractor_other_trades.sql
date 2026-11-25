-- Up Migration

-- The trades a contractor offers besides their main `trade`. Kept apart from `trade`, not
-- folded into one list, so this change is purely additive: existing rows get an empty list,
-- inserts that leave the column out still work, and a query on `trade` still finds every
-- contractor by their main trade. The API shows both as one `trades` list, main trade first.
ALTER TABLE contractors
  ADD COLUMN other_trades text[] NOT NULL DEFAULT '{}'
  -- The main trade is not repeated here.
  CHECK (NOT (trade = ANY (other_trades)));

-- Searches by trade now look in both places.
CREATE INDEX contractors_other_trades_idx ON contractors USING gin (other_trades);

-- Down Migration
DROP INDEX contractors_other_trades_idx;
ALTER TABLE contractors DROP COLUMN other_trades;
