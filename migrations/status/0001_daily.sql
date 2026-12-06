-- A year of status history (#418, worker/status-history.js): one row per UTC day, rolled up from
-- Analytics Engine (which keeps about three months) by the five-minute cron. Aggregates only: no
-- address, user agent or page. A day with no probes has probes = 0 and is not shown.
CREATE TABLE daily (
  day TEXT PRIMARY KEY,
  probes INTEGER NOT NULL,
  ok INTEGER NOT NULL,
  p75_ms REAL,
  p95_ms REAL,
  csp_reports INTEGER,
  client_errors INTEGER,
  rolled_up_at TEXT NOT NULL
);

-- API latency per route and day
CREATE TABLE daily_route (
  day TEXT NOT NULL,
  route TEXT NOT NULL,
  p75_ms REAL,
  p95_ms REAL,
  PRIMARY KEY (day, route)
);
