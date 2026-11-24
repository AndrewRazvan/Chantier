-- Up Migration

-- The LLM call takes seconds and is retried, so the worker no longer plans a project inside
-- the transaction that locks it. It claims the project by setting this lease and commits;
-- other workers skip a project whose lease has not run out. It then calls the model with
-- no transaction open, and saves the plan only if the project is still pending. A worker
-- that crashes mid-call leaves the project pending, and it is planned again once the
-- lease runs out.
ALTER TABLE projects ADD COLUMN plan_claimed_until timestamptz;

-- Down Migration
ALTER TABLE projects DROP COLUMN plan_claimed_until;
