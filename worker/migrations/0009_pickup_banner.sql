-- pickup_banner: show a red "orders to pick up today, not packed yet" banner on this
-- person's Pack Trees screen (Trent and Tyler to start with; changeable in Settings).
ALTER TABLE employees ADD COLUMN pickup_banner INTEGER NOT NULL DEFAULT 0;
UPDATE employees SET pickup_banner = 1 WHERE name IN ('Trent', 'Tyler');
