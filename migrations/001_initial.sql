CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  starts_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS holds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL CHECK (length(trim(user_id)) > 0),
  event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  status text NOT NULL CHECK (status IN ('active', 'paying', 'confirmed', 'expired', 'failed')),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS seats (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  seat_number integer NOT NULL CHECK (seat_number > 0),
  status text NOT NULL DEFAULT 'available' CHECK (status IN ('available', 'held', 'paying', 'sold')),
  hold_id uuid REFERENCES holds(id) ON DELETE SET NULL,
  hold_expires_at timestamptz,
  price numeric(10, 2) NOT NULL CHECK (price >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (event_id, seat_number),
  CHECK ((status = 'available' AND hold_id IS NULL AND hold_expires_at IS NULL) OR
         (status IN ('held', 'paying') AND hold_id IS NOT NULL AND hold_expires_at IS NOT NULL) OR
         (status = 'sold' AND hold_expires_at IS NULL))
);

CREATE TABLE IF NOT EXISTS payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hold_id uuid NOT NULL REFERENCES holds(id) ON DELETE RESTRICT,
  idempotency_key text NOT NULL UNIQUE,
  status text NOT NULL CHECK (status IN ('pending', 'succeeded', 'failed')),
  amount numeric(10, 2) NOT NULL CHECK (amount >= 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS holds_one_open_per_user_event
  ON holds (user_id, event_id)
  WHERE status IN ('active', 'paying');

CREATE INDEX IF NOT EXISTS seats_event_status_idx ON seats (event_id, status);
CREATE INDEX IF NOT EXISTS seats_hold_id_idx ON seats (hold_id) WHERE hold_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS holds_event_status_idx ON holds (event_id, status);
CREATE INDEX IF NOT EXISTS holds_expires_at_idx ON holds (expires_at) WHERE status IN ('active', 'paying');
CREATE INDEX IF NOT EXISTS payments_hold_id_idx ON payments (hold_id);
