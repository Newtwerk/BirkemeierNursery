-- Returns on delivered orders (Tyler, 2026-12-17): a customer brings trees and/or tote
-- boxes back. The order's own lines stay as delivered; each return is kept as extra
-- lines, so the history shows what went out and what came back. Returned trees go
-- back into yard inventory as loose trees (an 'order_return' ledger row with no
-- packing entry, so they never add to the season's packed/counted totals).
CREATE TABLE order_returns (
  id             INTEGER PRIMARY KEY,
  order_id       INTEGER NOT NULL REFERENCES orders(id),
  totes          INTEGER NOT NULL DEFAULT 0 CHECK (totes >= 0),
  notes          TEXT,
  tote_return_id INTEGER REFERENCES tote_returns(id),
  employee_id    INTEGER NOT NULL REFERENCES employees(id),
  created_at     TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  undone_at      TEXT,
  undone_by      INTEGER REFERENCES employees(id),
  request_id     TEXT    UNIQUE
);
CREATE INDEX order_returns_by_order ON order_returns(order_id);

CREATE TABLE order_return_lines (
  id          INTEGER PRIMARY KEY,
  return_id   INTEGER NOT NULL REFERENCES order_returns(id),
  variety_id  INTEGER NOT NULL REFERENCES varieties(id),
  trees       INTEGER NOT NULL CHECK (trees > 0)
);
CREATE INDEX order_return_lines_by_return ON order_return_lines(return_id);

-- A tote return ticket made from an order's Return button links back to that order.
ALTER TABLE tote_returns ADD COLUMN order_id INTEGER REFERENCES orders(id);
