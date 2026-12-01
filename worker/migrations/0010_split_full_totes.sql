-- A tote holds 500 trees. For orders not packed yet, every full 500 custom trees of a
-- variety becomes a bank box of 500 (added to that variety's 500 bank box line), and
-- the rest stays custom. E.g. 6,460 McDonald custom: 12 bank boxes of 500 and 460 custom.
-- Not Packed orders have no inventory records yet, so only the order lines change.
CREATE TABLE _split_totes AS
  SELECT ol.order_id, ol.variety_id, SUM(ol.trees / 500) AS boxes
    FROM order_lines ol JOIN orders o ON o.id = ol.order_id
   WHERE ol.kind = 'tote' AND ol.trees >= 500 AND o.status = 'not_packed' AND o.deleted_at IS NULL
   GROUP BY ol.order_id, ol.variety_id;

UPDATE order_lines SET
  boxes = boxes + (SELECT s.boxes FROM _split_totes s WHERE s.order_id = order_lines.order_id AND s.variety_id = order_lines.variety_id),
  trees = (boxes + (SELECT s.boxes FROM _split_totes s WHERE s.order_id = order_lines.order_id AND s.variety_id = order_lines.variety_id)) * 500
 WHERE kind = 'bank' AND box_size = 500
   AND EXISTS (SELECT 1 FROM _split_totes s WHERE s.order_id = order_lines.order_id AND s.variety_id = order_lines.variety_id)
   AND id = (SELECT MIN(b.id) FROM order_lines b WHERE b.order_id = order_lines.order_id AND b.variety_id = order_lines.variety_id
                AND b.kind = 'bank' AND b.box_size = 500);

INSERT INTO order_lines (order_id, kind, variety_id, boxes, box_size, trees)
  SELECT s.order_id, 'bank', s.variety_id, s.boxes, 500, s.boxes * 500 FROM _split_totes s
   WHERE NOT EXISTS (SELECT 1 FROM order_lines b WHERE b.order_id = s.order_id AND b.variety_id = s.variety_id
                       AND b.kind = 'bank' AND b.box_size = 500);

DELETE FROM order_lines
 WHERE kind = 'tote' AND trees >= 500 AND trees % 500 = 0
   AND EXISTS (SELECT 1 FROM _split_totes s WHERE s.order_id = order_lines.order_id AND s.variety_id = order_lines.variety_id);
UPDATE order_lines SET trees = trees % 500
 WHERE kind = 'tote' AND trees >= 500
   AND EXISTS (SELECT 1 FROM _split_totes s WHERE s.order_id = order_lines.order_id AND s.variety_id = order_lines.variety_id);

INSERT INTO change_log (employee_id, action, description, order_id)
  SELECT NULL, 'order_contents', 'Custom trees over 500 moved into ' || s.boxes || ' bank box' || CASE WHEN s.boxes = 1 THEN '' ELSE 'es' END
         || ' of 500 ' || v.name || ' (a tote holds 500 trees)', s.order_id
    FROM _split_totes s JOIN varieties v ON v.id = s.variety_id;

UPDATE orders SET version = version + 1 WHERE id IN (SELECT order_id FROM _split_totes);
DROP TABLE _split_totes;
