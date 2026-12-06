-- "Customer notified order ready" checkbox on the order screen (Tyler, 2026-12-06).
ALTER TABLE orders ADD COLUMN customer_notified_at TEXT;
ALTER TABLE orders ADD COLUMN customer_notified_by INTEGER REFERENCES employees(id);
