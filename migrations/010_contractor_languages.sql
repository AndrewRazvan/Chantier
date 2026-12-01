-- Up Migration

-- The languages a contractor works in, as ISO 639-1 codes. Backward compatible: existing
-- rows get an empty list ("not stated"), existing INSERTs that leave the column out still
-- work, and existing queries do not read it.
--
-- Numbered 010, not 005 as first planned: 006 to 009 were applied before this was written,
-- and node-pg-migrate refuses a database that ran a later migration before an earlier one.
ALTER TABLE contractors
  ADD COLUMN languages text[] NOT NULL DEFAULT '{}'
  -- Every element is two lower-case letters. Joined with commas, the whole list must match.
  CHECK (array_to_string(languages, ',') ~ '^([a-z]{2}(,[a-z]{2})*)?$');

-- Down Migration
ALTER TABLE contractors DROP COLUMN languages;
