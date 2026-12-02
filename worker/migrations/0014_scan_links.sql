-- scan_token: the secret code in a box tag's QR link. The link opens a locked screen
-- that can only move that one order forward to Packed or Delivered, with no sign-in.
ALTER TABLE orders ADD COLUMN scan_token TEXT;
UPDATE orders SET scan_token = lower(hex(randomblob(16))) WHERE scan_token IS NULL;
CREATE UNIQUE INDEX orders_scan_token ON orders(scan_token);
-- The name recorded in History for changes made from a box tag's QR code. Never shown
-- on the sign-in screen or in Settings, and it can't sign in.
ALTER TABLE employees ADD COLUMN is_system INTEGER NOT NULL DEFAULT 0;
INSERT INTO employees (name, can_manage_orders, active, is_system, sort_order) VALUES ('Box tag QR code', 1, 0, 1, 9999);
