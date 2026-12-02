-- The iPhone date wheel could change a pickup date's year by accident (one order showed
-- Dec 10 in 2018). For orders not yet delivered, move a pickup day whose year is not 2026
-- or 2027 into the coming season: July to December is 2026, January to June is 2027.
UPDATE orders
SET pickup_date = (CASE WHEN CAST(substr(pickup_date, 6, 2) AS INTEGER) >= 7 THEN '2026' ELSE '2027' END) || substr(pickup_date, 5)
WHERE status != 'delivered' AND pickup_date IS NOT NULL AND substr(pickup_date, 1, 4) NOT IN ('2026', '2027');

UPDATE orders
SET pickup_end = (CASE WHEN CAST(substr(pickup_end, 6, 2) AS INTEGER) >= 7 THEN '2026' ELSE '2027' END) || substr(pickup_end, 5)
WHERE status != 'delivered' AND pickup_end IS NOT NULL AND substr(pickup_end, 1, 4) NOT IN ('2026', '2027');

-- A range whose last day now falls before its first day becomes a single day.
UPDATE orders SET pickup_end = NULL WHERE pickup_end IS NOT NULL AND pickup_end <= pickup_date;
