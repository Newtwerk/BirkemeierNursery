-- Tyler, 2026-11-28: everyone gets Orders permission (so anyone can mark an order
-- Packed or Delivered by scanning its box tag). New people get it by default.
UPDATE employees SET can_manage_orders = 1;
