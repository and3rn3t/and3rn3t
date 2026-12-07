-- #475: how many times the cron has started checking a mention. It is counted before the check, so a
-- check that never finishes (the invocation is stopped) still counts, and a mention is given up after
-- a few attempts instead of being first in line forever. A mention sent again starts from 0, at most
-- once a day (worker/webmention.js).
ALTER TABLE mentions ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
