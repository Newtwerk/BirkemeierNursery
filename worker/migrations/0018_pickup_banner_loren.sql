-- Tyler (2026-12-04): the pickup banner (unpacked orders picking up today or tomorrow)
-- is for Trent, Tyler and Loren. Still changeable per person in Settings.
UPDATE employees SET pickup_banner = 1 WHERE name IN ('Trent', 'Tyler', 'Loren');
