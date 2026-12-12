CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  starts_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS holds (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL CHECK (length(trim(user_id)) > 0),
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('active', 'paying', 'confirmed', 'expired', 'failed')),
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS seats (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  section TEXT NOT NULL DEFAULT 'Orchestra',
  seat_row TEXT NOT NULL DEFAULT 'A',
  seat_number INTEGER NOT NULL CHECK (seat_number > 0),
  status TEXT NOT NULL DEFAULT 'available' CHECK (status IN ('available', 'held', 'paying', 'sold')),
  hold_id TEXT REFERENCES holds(id) ON DELETE SET NULL,
  hold_expires_at TEXT,
  price NUMERIC NOT NULL CHECK (price >= 0),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (event_id, seat_number),
  CHECK ((status = 'available' AND hold_id IS NULL AND hold_expires_at IS NULL) OR
         (status IN ('held', 'paying') AND hold_id IS NOT NULL AND hold_expires_at IS NOT NULL) OR
         (status = 'sold' AND hold_expires_at IS NULL))
);

CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY,
  hold_id TEXT NOT NULL REFERENCES holds(id) ON DELETE RESTRICT,
  idempotency_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('authorization_pending', 'authorizing', 'authorized', 'capturing', 'capture_pending', 'succeeded', 'failed', 'void_pending', 'voiding')),
  amount NUMERIC NOT NULL CHECK (amount >= 0),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS holds_one_open_per_user_event ON holds(user_id, event_id) WHERE status IN ('active', 'paying');
CREATE UNIQUE INDEX IF NOT EXISTS payments_one_in_flight_per_hold ON payments(hold_id) WHERE status IN ('authorization_pending', 'authorizing', 'authorized', 'capturing', 'capture_pending', 'void_pending', 'voiding');
CREATE INDEX IF NOT EXISTS seats_event_status_idx ON seats(event_id, status);
CREATE INDEX IF NOT EXISTS seats_hold_id_idx ON seats(hold_id) WHERE hold_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS seats_event_layout_idx ON seats(event_id, section, seat_row, seat_number);
CREATE INDEX IF NOT EXISTS holds_event_status_idx ON holds(event_id, status);
CREATE INDEX IF NOT EXISTS holds_expires_at_idx ON holds(expires_at) WHERE status IN ('active', 'paying');
CREATE INDEX IF NOT EXISTS payments_hold_id_idx ON payments(hold_id);
