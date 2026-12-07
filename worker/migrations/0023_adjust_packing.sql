-- Adjust packing (Tyler, 2026-12-07): Tyler and Trent can move an order's trees between
-- bank boxes, custom totes and bags by hand, without changing how many trees of each
-- variety the order has.
-- tote_plan: JSON { totes: [[{variety_id, trees}]], bags: [{variety_id, trees}] } when the
--   custom totes were set by hand (NULL = worked out automatically).
-- auto_lines: JSON of the order's lines from before the first hand adjustment, so
--   "Back to automatic" can put them back. NULL = packing is automatic.
ALTER TABLE orders ADD COLUMN tote_plan TEXT;
ALTER TABLE orders ADD COLUMN auto_lines TEXT;
ALTER TABLE employees ADD COLUMN adjust_packing INTEGER NOT NULL DEFAULT 0;
UPDATE employees SET adjust_packing = 1 WHERE name IN ('Tyler', 'Trent');
