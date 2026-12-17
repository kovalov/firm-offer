-- The promise ledger (Task 14).
-- One row for each signed offer that the comparison site records.
-- statement: the verified statement as JSON, without the field city. The ledger keeps no buyer data.
-- signature: the shop's signature. The ledger does not publish it: with the five delivery
-- cities, anyone could find the removed city by trial verification.
-- outcome: NULL while nobody knows the result, then "kept" or "broken". In the contest the
-- outcomes are demo data (worker/seed/demo-outcomes.sql).
CREATE TABLE IF NOT EXISTS promises (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  shop TEXT NOT NULL,
  ref TEXT NOT NULL,
  statement TEXT NOT NULL,
  signature TEXT NOT NULL,
  recorded_at TEXT NOT NULL,
  outcome TEXT CHECK (outcome IS NULL OR outcome IN ('kept', 'broken')),
  UNIQUE (shop, ref)
);
