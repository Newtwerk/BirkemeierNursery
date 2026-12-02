-- inbox_seen_at: when this person last opened their Notes tab (Nancy). Newer voice
-- notes, tote returns and order changes by other people show as new.
ALTER TABLE employees ADD COLUMN inbox_seen_at TEXT;
UPDATE employees SET inbox_seen_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now');
