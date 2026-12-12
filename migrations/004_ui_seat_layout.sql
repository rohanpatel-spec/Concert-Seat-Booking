ALTER TABLE seats
  ADD COLUMN IF NOT EXISTS section text NOT NULL DEFAULT 'Orchestra',
  ADD COLUMN IF NOT EXISTS seat_row text NOT NULL DEFAULT 'A';

UPDATE seats
   SET section = CASE
                   WHEN seat_number <= 200 THEN 'Orchestra'
                   WHEN seat_number <= 350 THEN 'Mezzanine'
                   ELSE 'Balcony'
                 END,
       seat_row = chr(65 + (((seat_number - 1) / 20) % 26));

CREATE INDEX IF NOT EXISTS seats_event_layout_idx
  ON seats (event_id, section, seat_row, seat_number);
