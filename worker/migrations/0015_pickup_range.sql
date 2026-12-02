-- Pickup can be one day (pickup_date) or a range (pickup_date to pickup_end), with an
-- optional note about the pickup.
ALTER TABLE orders ADD COLUMN pickup_end TEXT;
ALTER TABLE orders ADD COLUMN pickup_note TEXT;
