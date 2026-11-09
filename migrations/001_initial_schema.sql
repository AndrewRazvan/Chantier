-- Up Migration
CREATE TYPE user_role AS ENUM ('homeowner', 'contractor');

CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL,
  password_hash text NOT NULL,
  role          user_role NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX users_email_unique ON users (lower(email));

-- Down Migration
DROP TABLE users;
DROP TYPE user_role;
