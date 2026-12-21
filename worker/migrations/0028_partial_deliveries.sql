-- Partial deliveries (Tyler, 2026-12-21): "Partially delivered" on an order when only
-- some of it goes out (e.g. 2 of 4 bank boxes). The order's own lines stay as ordered;
-- each partial delivery is kept as extra lines, so the order shows what went out and
-- what is still left. Delivered bank boxes leave the yard right away (like a delivered
-- order); custom trees already left the yard when the order was Packed. Marking the
-- order Delivered later sends out the rest. A partial delivery can be undone.
-- (0027 is used by the tree-returns banner change.)
CREATE TABLE order_deliveries (
  id          INTEGER PRIMARY KEY,
  order_id    INTEGER NOT NULL REFERENCES orders(id),
  notes       TEXT,
  employee_id INTEGER NOT NULL REFERENCES employees(id),
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  undone_at   TEXT,
  undone_by   INTEGER REFERENCES employees(id),
  request_id  TEXT    UNIQUE
);
CREATE INDEX order_deliveries_by_order ON order_deliveries(order_id);

CREATE TABLE order_delivery_lines (
  id          INTEGER PRIMARY KEY,
  delivery_id INTEGER NOT NULL REFERENCES order_deliveries(id),
  kind        TEXT    NOT NULL CHECK (kind IN ('tote','bank')),
  variety_id  INTEGER NOT NULL REFERENCES varieties(id),
  boxes       INTEGER,
  box_size    INTEGER,
  trees       INTEGER NOT NULL CHECK (trees > 0)
);
CREATE INDEX order_delivery_lines_by_delivery ON order_delivery_lines(delivery_id);

-- What has gone out so far on each order through partial deliveries (not undone).
CREATE VIEW partly_delivered AS
  SELECT d.order_id, dl.kind, dl.variety_id, dl.box_size, SUM(dl.boxes) AS boxes, SUM(dl.trees) AS trees
    FROM order_delivery_lines dl JOIN order_deliveries d ON d.id = dl.delivery_id
   WHERE d.undone_at IS NULL
   GROUP BY d.order_id, dl.kind, dl.variety_id, dl.box_size;

-- What each order still has to deliver: its lines minus partial deliveries. Inventory's
-- promised trees and boxes use this, so trees that went out are no longer promised.
CREATE VIEW open_order_lines AS
  SELECT ol.order_id, ol.kind, ol.variety_id, ol.box_size,
         ol.boxes - COALESCE(pd.boxes, 0) AS boxes,
         ol.trees - COALESCE(pd.trees, 0) AS trees
    FROM (SELECT order_id, kind, variety_id, box_size, SUM(boxes) AS boxes, SUM(trees) AS trees
            FROM order_lines GROUP BY order_id, kind, variety_id, box_size) ol
    LEFT JOIN partly_delivered pd
      ON pd.order_id = ol.order_id AND pd.kind = ol.kind AND pd.variety_id = ol.variety_id AND pd.box_size IS ol.box_size
   WHERE ol.trees - COALESCE(pd.trees, 0) > 0;
