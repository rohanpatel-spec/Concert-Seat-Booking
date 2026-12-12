ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_status_check;

ALTER TABLE payments
  ADD CONSTRAINT payments_status_check
  CHECK (status IN ('authorizing', 'authorized', 'capture_pending', 'succeeded', 'failed'));

CREATE UNIQUE INDEX IF NOT EXISTS payments_one_in_flight_per_hold
  ON payments (hold_id)
  WHERE status IN ('authorizing', 'authorized', 'capture_pending');

ALTER TABLE seats DROP CONSTRAINT IF EXISTS seats_check;

ALTER TABLE seats
  ADD CONSTRAINT seats_check
  CHECK ((status = 'available' AND hold_id IS NULL AND hold_expires_at IS NULL) OR
         (status IN ('held', 'paying') AND hold_id IS NOT NULL AND hold_expires_at IS NOT NULL) OR
         (status = 'sold' AND hold_expires_at IS NULL));
