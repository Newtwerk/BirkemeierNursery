-- Where an order's boxes are kept (Tyler, 2026-12-10): Loren's (default) or Obrist.
ALTER TABLE orders ADD COLUMN box_location TEXT NOT NULL DEFAULT 'loren';
