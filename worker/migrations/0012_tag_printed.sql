-- tag_printed_at: when someone first printed this order's box tag. Orders not packed
-- whose tag isn't printed yet show under "Not Printed".
ALTER TABLE orders ADD COLUMN tag_printed_at TEXT;
-- drafts_first: new orders this person makes start as drafts only they can see,
-- shared with everyone when they print the box tag (Nancy to start with).
ALTER TABLE employees ADD COLUMN drafts_first INTEGER NOT NULL DEFAULT 0;
UPDATE employees SET drafts_first = 1 WHERE name = 'Nancy';
-- Orders already packed or delivered had their tags printed.
UPDATE orders SET tag_printed_at = updated_at WHERE status IN ('packed', 'delivered');
