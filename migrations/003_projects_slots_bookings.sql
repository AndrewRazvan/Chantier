-- Up Migration
CREATE TYPE plan_status AS ENUM ('pending', 'ready', 'failed');
CREATE TYPE plan_source AS ENUM ('llm', 'template');
CREATE TYPE slot_status AS ENUM ('open', 'held', 'booked');
CREATE TYPE booking_status AS ENUM (
  'pending_confirmation',
  'confirmed',
  'declined',
  'expired',
  'cancelled'
);

CREATE TABLE projects (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  description text NOT NULL,
  region      text NOT NULL,
  address     text NOT NULL,
  plan_status plan_status NOT NULL DEFAULT 'pending',
  plan_source plan_source,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX projects_owner_idx ON projects (owner_id, created_at DESC);

CREATE TABLE tasks (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  position   integer NOT NULL CHECK (position > 0),
  title      text NOT NULL,
  trade      text NOT NULL,
  UNIQUE (project_id, position),
  -- Lets bookings prove that a task belongs to the booked project.
  UNIQUE (id, project_id)
);

CREATE TABLE slots (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contractor_id uuid NOT NULL REFERENCES contractors (id) ON DELETE CASCADE,
  starts_at     timestamptz NOT NULL,
  ends_at       timestamptz NOT NULL,
  status        slot_status NOT NULL DEFAULT 'open',
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at),
  UNIQUE (contractor_id, starts_at)
);

CREATE INDEX slots_open_idx ON slots (contractor_id, starts_at) WHERE status = 'open';

CREATE TABLE bookings (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slot_id         uuid NOT NULL REFERENCES slots (id),
  project_id      uuid NOT NULL,
  task_id         uuid NOT NULL,
  homeowner_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  note            text NOT NULL DEFAULT '',
  status          booking_status NOT NULL DEFAULT 'pending_confirmation',
  hold_expires_at timestamptz NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (task_id, project_id) REFERENCES tasks (id, project_id) ON DELETE CASCADE
);

-- Backstops: even buggy code cannot create two live bookings for one slot or one task.
CREATE UNIQUE INDEX bookings_live_slot_unique ON bookings (slot_id)
  WHERE status IN ('pending_confirmation', 'confirmed');
CREATE UNIQUE INDEX bookings_live_task_unique ON bookings (task_id)
  WHERE status IN ('pending_confirmation', 'confirmed');

CREATE INDEX bookings_homeowner_idx ON bookings (homeowner_id);
CREATE INDEX bookings_expiring_idx ON bookings (hold_expires_at)
  WHERE status = 'pending_confirmation';

-- Down Migration
DROP TABLE bookings;
DROP TABLE slots;
DROP TABLE tasks;
DROP TABLE projects;
DROP TYPE booking_status;
DROP TYPE slot_status;
DROP TYPE plan_source;
DROP TYPE plan_status;
