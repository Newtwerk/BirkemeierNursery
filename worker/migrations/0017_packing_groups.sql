-- Packing entries of the same variety by the same person within 2 minutes of each other
-- (e.g. 3 boxes of 500, then 346 custom trees) show as one combined entry. Each keeps
-- its own row and inventory record; group_id points at the first entry of the group.
ALTER TABLE packing_entries ADD COLUMN group_id INTEGER REFERENCES packing_entries(id);
