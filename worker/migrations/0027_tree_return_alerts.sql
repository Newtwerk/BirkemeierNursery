-- Tree returns flag in red for Nancy (people with delivery_alerts) until one of them
-- marks the return seen (Tyler, 2026-12-17). Returns made before this start as seen.
ALTER TABLE order_returns ADD COLUMN unseen INTEGER NOT NULL DEFAULT 0;
