-- Delivery notes on orders (e.g. "will bring back 3 totes"). New or changed notes are
-- flagged in red for the people with delivery_alerts until one of them marks them seen.
ALTER TABLE orders ADD COLUMN delivery_notes TEXT;
ALTER TABLE orders ADD COLUMN delivery_notes_unseen INTEGER NOT NULL DEFAULT 0;
ALTER TABLE employees ADD COLUMN delivery_alerts INTEGER NOT NULL DEFAULT 0;
UPDATE employees SET delivery_alerts = 1 WHERE name = 'Nancy';
