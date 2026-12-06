-- #476: a site's first mention waits for a person before it is listed. approved_at is when it was
-- approved (`pnpm webmention:approve`), or when it was verified for a site that already has an
-- approved mention. GET /webmentions lists only verified rows that have it. Mentions already up
-- when this ran count as approved, so nothing that was showing disappears.
ALTER TABLE mentions ADD COLUMN approved_at TEXT;
UPDATE mentions SET approved_at = COALESCE(checked_at, received_at) WHERE status = 'verified';
