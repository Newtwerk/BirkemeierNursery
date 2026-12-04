-- see_drafts: lists every order, including other people's drafts and orders whose box tag
-- isn't printed yet, labeled so they can be told apart (Tyler, 2026-12-04: Tyler and
-- Trent; administrators always can). Other people's drafts are view only.
ALTER TABLE employees ADD COLUMN see_drafts INTEGER NOT NULL DEFAULT 0;
UPDATE employees SET see_drafts = 1 WHERE name IN ('Tyler', 'Trent');
