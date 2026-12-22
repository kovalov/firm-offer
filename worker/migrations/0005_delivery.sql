-- The shop's signed report of a delivery (POST /ledger/deliveries in worker/src/ledger.js).
--
-- The report has its own columns, apart from the stock outcome: a delivery does not change
-- "kept" or "broken". All of them are NULL until the shop reports the delivery. The first
-- report is final.
--    delivered_on: the day of the delivery that the shop reported, YYYY-MM-DD. "On time" or
--      "late" is not stored: the Worker compares this date with the promised date.
--    delivery_source: "shop", or "demo-owner" for a demo item, where a visitor chose the day.
--    delivery_reported_at: the time of the report (reported_at), from the shop's clock.
--    delivery_evidence: the signed report as JSON. The ledger does not publish it, because it
--      has the ref of the offer. The hash chain has its SHA-256.
--    delivery_seq: the seq of the chain entry of the report.
--
-- Apply this migration before the deploy of the Worker that reads these columns. The old
-- Worker still works with the new table: it does not use the new columns.

ALTER TABLE promises ADD COLUMN delivered_on TEXT;
ALTER TABLE promises ADD COLUMN delivery_source TEXT CHECK (delivery_source IS NULL OR delivery_source IN ('shop', 'demo-owner'));
ALTER TABLE promises ADD COLUMN delivery_reported_at TEXT;
ALTER TABLE promises ADD COLUMN delivery_evidence TEXT;
ALTER TABLE promises ADD COLUMN delivery_seq INTEGER;
