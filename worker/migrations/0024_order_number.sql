-- Order numbers people can rearrange (Tyler, 2026-12-09). The number shown as "#N"
-- everywhere; the order's id stays the same behind the scenes (links, box tag QR codes).
ALTER TABLE orders ADD COLUMN order_number INTEGER;
UPDATE orders SET order_number = id;
