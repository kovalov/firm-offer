-- Signed outcomes and the hash chain of the promise ledger.
--
-- 1. The table promises gets new columns. SQLite cannot change a CHECK constraint, so the
--    migration makes a new table, copies the rows and replaces the old table.
--    demo: 1 for a record that the operator added (worker/seed/demo-outcomes.sql). Such a
--      record has no signature: signature = ''. A record from the comparison site has 0.
--    outcome: NULL, "kept", "broken" or "overdue_unknown". "overdue_unknown" is for a later
--      watchdog: the delivery date passed and no answer proves the outcome.
--    outcome_source: "demo" (the operator), "signed_answer" (the shop's signed answer to a
--      reservation) or "watchdog".
--    outcome_at: the time of the answer that set the outcome (answered_at), or NULL.
--    outcome_evidence: the shop's signed answer as JSON. The ledger does not publish it,
--      because it has the ref of the offer.
--    outcome_seq: the seq of the chain entry that recorded the current outcome. A change of
--      the outcome and its chain entry are written together only when this value is as the
--      writer read it (ledger-chain-store.js).
-- 2. The table ledger_entries keeps the hash chain (shared/ledger-chain.js). The Worker
--    adds the first entries for the existing rows (ensureChain in ledger-chain-store.js).
--
-- The old Worker still works with the new table: it does not use the new columns.

CREATE TABLE promises_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  shop TEXT NOT NULL,
  ref TEXT NOT NULL,
  statement TEXT NOT NULL,
  signature TEXT NOT NULL,
  recorded_at TEXT NOT NULL,
  demo INTEGER NOT NULL DEFAULT 0 CHECK (demo IN (0, 1)),
  outcome TEXT CHECK (outcome IS NULL OR outcome IN ('kept', 'broken', 'overdue_unknown')),
  outcome_source TEXT CHECK (outcome_source IS NULL OR outcome_source IN ('demo', 'signed_answer', 'watchdog')),
  outcome_at TEXT,
  outcome_evidence TEXT,
  outcome_seq INTEGER,
  UNIQUE (shop, ref)
);

INSERT INTO promises_new (id, shop, ref, statement, signature, recorded_at, demo, outcome, outcome_source)
SELECT id, shop, ref, statement, signature, recorded_at,
       CASE WHEN signature = '' THEN 1 ELSE 0 END,
       outcome,
       CASE WHEN outcome IS NOT NULL AND signature = '' THEN 'demo' END
FROM promises;

DROP TABLE promises;
ALTER TABLE promises_new RENAME TO promises;

CREATE TABLE IF NOT EXISTS ledger_entries (
  seq INTEGER PRIMARY KEY,
  body TEXT NOT NULL,
  hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- One promise entry for each promise at most.
CREATE UNIQUE INDEX IF NOT EXISTS ledger_promise_entry ON ledger_entries (json_extract(body, '$.promise_id'))
  WHERE json_extract(body, '$.type') = 'promise';
