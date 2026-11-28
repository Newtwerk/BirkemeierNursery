-- Tyler (2026-11-28): make Felix's red slightly darker. Only changes it if it is
-- still the original color (so a color chosen later in Settings is kept).
UPDATE varieties SET color_hex = '#dc2626' WHERE name = 'Felix' AND color_hex = '#ef4444';
