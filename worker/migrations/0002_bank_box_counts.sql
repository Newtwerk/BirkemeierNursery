-- Track real bank boxes by size, not just trees.
-- On each inventory_ledger row, boxes = how many bank boxes of box_size were added (+)
-- or removed (-). Rows about loose trees or custom boxes leave both empty.
ALTER TABLE inventory_ledger ADD COLUMN box_size INTEGER;
ALTER TABLE inventory_ledger ADD COLUMN boxes INTEGER;

-- Fill in existing packing rows from their packing entries.
UPDATE inventory_ledger
   SET box_size = (SELECT p.box_size FROM packing_entries p WHERE p.id = inventory_ledger.packing_entry_id),
       boxes    = (SELECT p.boxes    FROM packing_entries p WHERE p.id = inventory_ledger.packing_entry_id)
 WHERE kind = 'packed';

-- Fill in existing bank box order rows when the order used a single box size for that variety.
UPDATE inventory_ledger
   SET box_size = (SELECT MIN(ol.box_size) FROM order_lines ol
                    WHERE ol.order_id = inventory_ledger.order_id
                      AND ol.variety_id = inventory_ledger.variety_id AND ol.kind = 'bank')
 WHERE part = 'bank'
   AND (SELECT COUNT(DISTINCT ol.box_size) FROM order_lines ol
         WHERE ol.order_id = inventory_ledger.order_id
           AND ol.variety_id = inventory_ledger.variety_id AND ol.kind = 'bank') = 1;
UPDATE inventory_ledger SET boxes = quantity / box_size
 WHERE part = 'bank' AND box_size IS NOT NULL AND quantity % box_size = 0;
UPDATE inventory_ledger SET box_size = NULL WHERE part = 'bank' AND boxes IS NULL;

CREATE INDEX ledger_boxes ON inventory_ledger(variety_id, box_size) WHERE boxes IS NOT NULL;
