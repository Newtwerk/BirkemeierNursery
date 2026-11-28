-- Totes customers bring back. New returns are flagged in red for the people with
-- delivery_alerts (Nancy) until one of them marks them seen.
CREATE TABLE tote_returns (
  id            INTEGER PRIMARY KEY,
  customer_name TEXT    NOT NULL,
  totes         INTEGER NOT NULL CHECK (totes > 0),
  notes         TEXT,
  employee_id   INTEGER NOT NULL REFERENCES employees(id),
  created_at    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  unseen        INTEGER NOT NULL DEFAULT 1,
  request_id    TEXT    UNIQUE
);
