-- Model proxy usage (Task 16).
-- usage: the number of model calls for each visitor on each UTC day.
-- visitor_hash is the SHA-256 of the day and the CF-Connecting-IP address. The IP address is not stored.
CREATE TABLE IF NOT EXISTS usage (
  day TEXT NOT NULL,
  visitor_hash TEXT NOT NULL,
  calls INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, visitor_hash)
);

-- spend: the total model cost for all visitors, in millionths of a US dollar.
-- The table has one row only (id = 1).
CREATE TABLE IF NOT EXISTS spend (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  total_micro_usd INTEGER NOT NULL DEFAULT 0
);

INSERT OR IGNORE INTO spend (id, total_micro_usd) VALUES (1, 0);
