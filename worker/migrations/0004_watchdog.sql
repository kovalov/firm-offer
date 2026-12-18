-- The runs of the ledger watchdog (worker/src/watchdog.js).
-- The table has one row only (id = 1): the time of the last run and how many promises it
-- marked as overdue. GET /ledger/promises shows last_run_at, so anybody can see that the
-- watchdog runs.
CREATE TABLE IF NOT EXISTS watchdog_runs (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  last_run_at TEXT NOT NULL,
  last_marked INTEGER NOT NULL
);
