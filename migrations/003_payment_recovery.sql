ALTER TABLE payments
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_status_check;

ALTER TABLE payments
  ADD CONSTRAINT payments_status_check
  CHECK (status IN (
    'authorization_pending', 'authorizing', 'authorized', 'capturing', 'capture_pending',
    'succeeded', 'failed', 'void_pending', 'voiding'
  ));

DROP INDEX IF EXISTS payments_one_in_flight_per_hold;
CREATE UNIQUE INDEX payments_one_in_flight_per_hold
  ON payments (hold_id)
  WHERE status IN ('authorization_pending', 'authorizing', 'authorized', 'capturing', 'capture_pending', 'void_pending', 'voiding');
