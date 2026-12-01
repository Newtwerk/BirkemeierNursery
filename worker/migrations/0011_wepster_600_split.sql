-- Tyler: custom trees turned into bank boxes use 600-tree boxes for Wepster (500 for
-- every other variety). Redo the Wepster conversions made by 0010 on orders that are
-- still Not Packed: take back the 500 boxes it added, then split the trees into 600s.
CREATE TABLE _wep AS
  SELECT c.order_id, v.id AS variety_id,
         SUM(CAST(substr(c.description, 34) AS INTEGER)) AS n
    FROM change_log c
    JOIN orders o ON o.id = c.order_id
    JOIN varieties v ON lower(trim(v.name)) = 'wepster'
   WHERE c.employee_id IS NULL AND c.action = 'order_contents'
     AND substr(c.description, 1, 33) = 'Custom trees over 500 moved into ' AND instr(c.description, ' of 500 Wepster ') > 0
     AND o.status = 'not_packed' AND o.deleted_at IS NULL
   GROUP BY c.order_id, v.id;

ALTER TABLE _wep ADD COLUMN total INTEGER;
UPDATE _wep SET total = n * 500 + COALESCE((SELECT SUM(l.trees) FROM order_lines l
  WHERE l.order_id = _wep.order_id AND l.variety_id = _wep.variety_id AND l.kind = 'tote'), 0);

-- Take back the 500 boxes.
DELETE FROM order_lines
 WHERE kind = 'bank' AND box_size = 500
   AND boxes <= (SELECT w.n FROM _wep w WHERE w.order_id = order_lines.order_id AND w.variety_id = order_lines.variety_id);
UPDATE order_lines SET
  boxes = boxes - (SELECT w.n FROM _wep w WHERE w.order_id = order_lines.order_id AND w.variety_id = order_lines.variety_id),
  trees = (boxes - (SELECT w.n FROM _wep w WHERE w.order_id = order_lines.order_id AND w.variety_id = order_lines.variety_id)) * 500
 WHERE kind = 'bank' AND box_size = 500
   AND EXISTS (SELECT 1 FROM _wep w WHERE w.order_id = order_lines.order_id AND w.variety_id = order_lines.variety_id);

-- Custom trees: whatever is left after full 600s.
DELETE FROM order_lines
 WHERE kind = 'tote' AND EXISTS (SELECT 1 FROM _wep w WHERE w.order_id = order_lines.order_id AND w.variety_id = order_lines.variety_id);
INSERT INTO order_lines (order_id, kind, variety_id, trees)
  SELECT order_id, 'tote', variety_id, total % 600 FROM _wep WHERE total % 600 > 0;

-- Full 600 boxes.
UPDATE order_lines SET
  boxes = boxes + (SELECT w.total / 600 FROM _wep w WHERE w.order_id = order_lines.order_id AND w.variety_id = order_lines.variety_id),
  trees = (boxes + (SELECT w.total / 600 FROM _wep w WHERE w.order_id = order_lines.order_id AND w.variety_id = order_lines.variety_id)) * 600
 WHERE kind = 'bank' AND box_size = 600
   AND id = (SELECT MIN(b.id) FROM order_lines b WHERE b.order_id = order_lines.order_id AND b.variety_id = order_lines.variety_id
               AND b.kind = 'bank' AND b.box_size = 600)
   AND EXISTS (SELECT 1 FROM _wep w WHERE w.order_id = order_lines.order_id AND w.variety_id = order_lines.variety_id AND w.total >= 600);
INSERT INTO order_lines (order_id, kind, variety_id, boxes, box_size, trees)
  SELECT w.order_id, 'bank', w.variety_id, w.total / 600, 600, (w.total / 600) * 600 FROM _wep w
   WHERE w.total >= 600
     AND NOT EXISTS (SELECT 1 FROM order_lines b WHERE b.order_id = w.order_id AND b.variety_id = w.variety_id
                       AND b.kind = 'bank' AND b.box_size = 600);

INSERT INTO change_log (employee_id, action, description, order_id)
  SELECT NULL, 'order_contents', 'Wepster bank boxes changed to boxes of 600: ' || (total / 600) || ' bank box'
         || CASE WHEN total / 600 = 1 THEN '' ELSE 'es' END || ' of 600 and ' || (total % 600) || ' custom trees', order_id
    FROM _wep;
UPDATE orders SET version = version + 1 WHERE id IN (SELECT order_id FROM _wep);
DROP TABLE _wep;
