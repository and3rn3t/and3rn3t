-- Webmentions received for the posts (#457, worker/webmention.js).
-- A mention is due a check when checked_at is NULL (new, or sent again) or, once verified, a week
-- after its last check; the cron checks the due ones a few at a time.
CREATE TABLE mentions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL,
  target TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'verified', 'rejected', 'deleted')),
  reason TEXT,
  received_at TEXT NOT NULL,
  checked_at TEXT,
  kind TEXT,
  author_name TEXT,
  author_url TEXT,
  content TEXT,
  published TEXT,
  UNIQUE (source, target)
);
CREATE INDEX mentions_due ON mentions (checked_at);
CREATE INDEX mentions_target ON mentions (target, status);
