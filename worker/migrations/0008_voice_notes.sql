-- Short voice notes (recorded on a phone) for the people with delivery_alerts (Nancy).
-- The sound is kept right here in the database: notes are short and small, so no other
-- storage service is needed.
CREATE TABLE voice_notes (
  id          INTEGER PRIMARY KEY,
  employee_id INTEGER NOT NULL REFERENCES employees(id),
  audio       BLOB    NOT NULL,
  mime        TEXT    NOT NULL,
  seconds     INTEGER NOT NULL,
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  unseen      INTEGER NOT NULL DEFAULT 1,
  request_id  TEXT    UNIQUE
);
-- simple_home: after choosing their name, this person sees a simple screen of big
-- buttons (Rich: "Add voice note for Nancy") instead of the full website.
ALTER TABLE employees ADD COLUMN simple_home INTEGER NOT NULL DEFAULT 0;
UPDATE employees SET simple_home = 1 WHERE name = 'Rich';
