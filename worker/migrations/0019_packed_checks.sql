-- Custom tree lines checked off as packed on a partly packed order (Tyler, 2026-12-04).
-- One row per order and variety; it counts only while the order still has exactly
-- `trees` custom trees of that variety. Checking lines never changes status or inventory.
CREATE TABLE order_checks (
  order_id    INTEGER NOT NULL REFERENCES orders(id),
  variety_id  INTEGER NOT NULL REFERENCES varieties(id),
  trees       INTEGER NOT NULL,
  employee_id INTEGER NOT NULL REFERENCES employees(id),
  checked_at  TEXT    NOT NULL,
  PRIMARY KEY (order_id, variety_id)
);
-- check_packed: may check lines off (Loren, Tyler, Trent to start; changeable in Settings).
ALTER TABLE employees ADD COLUMN check_packed INTEGER NOT NULL DEFAULT 0;
UPDATE employees SET check_packed = 1 WHERE name IN ('Trent', 'Tyler', 'Loren');
