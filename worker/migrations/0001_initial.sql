-- Birkemeier Nursery database.
--
-- The key idea: yard inventory is never stored as a single number that gets
-- overwritten. Every change is a row in inventory_ledger, and the trees in the
-- yard for a variety are simply SUM(quantity) of its ledger rows. Rows are only
-- ever added, never edited or deleted, so the history always explains the total.

-- People who use the website.
CREATE TABLE employees (
  id                 INTEGER PRIMARY KEY,
  name               TEXT    NOT NULL UNIQUE,
  is_admin           INTEGER NOT NULL DEFAULT 0,  -- varieties, employees, settings
  can_pack           INTEGER NOT NULL DEFAULT 0,  -- packing entries, standard box sizes
  can_manage_orders  INTEGER NOT NULL DEFAULT 0,  -- customer orders, inventory adjustments
  active             INTEGER NOT NULL DEFAULT 1,  -- inactive people cannot sign in; their history stays
  sort_order         INTEGER NOT NULL DEFAULT 0
);

-- Tree varieties. "Removing" a variety hides it (active = 0) so old records keep their name.
CREATE TABLE varieties (
  id                    INTEGER PRIMARY KEY,
  name                  TEXT    NOT NULL UNIQUE,
  color_name            TEXT    NOT NULL,
  color_hex             TEXT    NOT NULL,
  standard_box_size     INTEGER NOT NULL CHECK (standard_box_size > 0),
  box_size_changed_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  active                INTEGER NOT NULL DEFAULT 1,
  sort_order            INTEGER NOT NULL DEFAULT 0
);

-- One row per packing entry made in the shed. Box size and tree count are copied
-- into the row, so changing a variety's standard size later never changes old entries.
-- A correction is a new row pointing at the original (corrects_id); the original
-- is marked with superseded_by and stays in the table unchanged otherwise.
CREATE TABLE packing_entries (
  id             INTEGER PRIMARY KEY,
  request_id     TEXT    NOT NULL UNIQUE,         -- stops a double-tapped Save from counting twice
  created_at     TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  employee_id    INTEGER NOT NULL REFERENCES employees(id),
  variety_id     INTEGER NOT NULL REFERENCES varieties(id),
  box_size       INTEGER,                         -- NULL for a custom quantity
  boxes          INTEGER,                         -- NULL for a custom quantity
  trees          INTEGER NOT NULL CHECK (trees >= 0),
  corrects_id    INTEGER REFERENCES packing_entries(id),
  superseded_by  INTEGER REFERENCES packing_entries(id),
  note           TEXT
);
CREATE INDEX packing_by_employee ON packing_entries(employee_id, created_at);

-- Customer orders (entered by staff; this is not a customer-facing shop).
-- status: 'not_packed' | 'packed' | 'delivered'
-- source: 'manual' today; a future invoice scanner would create 'scan' drafts for review.
-- version + edit_token make every change all-or-nothing and reject stale or repeated saves.
CREATE TABLE orders (
  id             INTEGER PRIMARY KEY,
  customer_name  TEXT    NOT NULL,
  pickup_date    TEXT,                            -- YYYY-MM-DD, optional
  status         TEXT    NOT NULL DEFAULT 'not_packed'
                 CHECK (status IN ('not_packed','packed','delivered')),
  notes          TEXT,
  source         TEXT    NOT NULL DEFAULT 'manual',
  created_at     TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  created_by     INTEGER REFERENCES employees(id),
  updated_at     TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  version        INTEGER NOT NULL DEFAULT 1,
  edit_token     TEXT,
  request_id     TEXT    UNIQUE,                  -- stops a double-tapped Create from making two orders
  deleted_at     TEXT
);

-- What is in an order. kind 'tote' = custom totes (trees), kind 'bank' = standard bank boxes.
-- For bank boxes the box size is copied in when entered, so trees = boxes * box_size stays fixed.
CREATE TABLE order_lines (
  id          INTEGER PRIMARY KEY,
  order_id    INTEGER NOT NULL REFERENCES orders(id),
  kind        TEXT    NOT NULL CHECK (kind IN ('tote','bank')),
  variety_id  INTEGER NOT NULL REFERENCES varieties(id),
  boxes       INTEGER,
  box_size    INTEGER,
  trees       INTEGER NOT NULL CHECK (trees > 0)
);
CREATE INDEX order_lines_by_order ON order_lines(order_id);

-- Every change to yard inventory. Positive = trees added to the yard, negative = trees left the yard.
-- kind: 'packed' | 'pack_correction' | 'totes_packed' | 'bank_delivered' | 'order_change' | 'adjustment'
-- part: for order rows, which part of the order ('tote' or 'bank') the trees belong to.
CREATE TABLE inventory_ledger (
  id                INTEGER PRIMARY KEY,
  created_at        TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  employee_id       INTEGER NOT NULL REFERENCES employees(id),
  variety_id        INTEGER NOT NULL REFERENCES varieties(id),
  quantity          INTEGER NOT NULL,
  kind              TEXT    NOT NULL,
  description       TEXT    NOT NULL,
  packing_entry_id  INTEGER REFERENCES packing_entries(id),
  order_id          INTEGER REFERENCES orders(id),
  part              TEXT,
  request_id        TEXT    UNIQUE                  -- stops a double-tapped manual adjustment from counting twice
);
CREATE INDEX ledger_by_variety ON inventory_ledger(variety_id, created_at);
CREATE INDEX ledger_by_order   ON inventory_ledger(order_id);

-- Changes that do not move trees (box sizes, order edits, employee changes, settings).
CREATE TABLE change_log (
  id           INTEGER PRIMARY KEY,
  created_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  employee_id  INTEGER REFERENCES employees(id),
  action       TEXT    NOT NULL,
  description  TEXT    NOT NULL,
  order_id     INTEGER REFERENCES orders(id),
  variety_id   INTEGER REFERENCES varieties(id)
);

-- Simple key/value settings Tyler can change.
CREATE TABLE settings (
  key    TEXT PRIMARY KEY,
  value  TEXT NOT NULL
);

-- Starting data -------------------------------------------------------------

INSERT INTO employees (name, is_admin, can_pack, can_manage_orders, sort_order) VALUES
  ('Trent', 0, 1, 0, 1),
  ('Loren', 0, 1, 0, 2),
  ('Rich',  0, 1, 0, 3),
  ('Tyler', 1, 1, 1, 4),
  ('Nancy', 0, 0, 1, 5);

-- Standard box sizes all start at 500. Tyler or a packer should set the 600-tree varieties.
INSERT INTO varieties (name, color_name, color_hex, standard_box_size, sort_order) VALUES
  ('McDonald',  'Pink',   '#f472b6', 500, 1),
  ('Polly-O',   'Yellow', '#facc15', 500, 2),
  ('Jefferson', 'Blue',   '#3b82f6', 500, 3),
  ('Wepster',   'Purple', '#8b5cf6', 500, 4),
  ('York',      'Green',  '#22c55e', 500, 5),
  ('Yamhill',   'White',  '#ffffff', 500, 6),
  ('Felix',     'Red',    '#ef4444', 500, 7),
  ('ETA',       'Yellow', '#facc15', 500, 8),
  ('Theta',     'Orange', '#f97316', 500, 9),
  ('Dorris',    'Beige',  '#e8d8b0', 500, 10);

INSERT INTO settings (key, value) VALUES
  ('site_name', 'Birkemeier Nursery'),
  ('box_size_choices', '500,600');
