-- Draft orders: an order with draft_by set is seen only by that employee and does not
-- count toward promised trees or boxes. Sharing it sets draft_by back to NULL.
ALTER TABLE orders ADD COLUMN draft_by INTEGER REFERENCES employees(id);
