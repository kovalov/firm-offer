-- How many promises (action "promises") and signed answers ("answers") each visitor sent to the
-- ledger, for the limits in shared/write-limit.js. visitor is a hash of the UTC day and the
-- network address. The address is not stored. minute is the minute of the last write. Rows of
-- earlier days are removed. Without this table the ledger still works, but without these limits.
CREATE TABLE IF NOT EXISTS visitor_writes (
  day TEXT NOT NULL,
  visitor TEXT NOT NULL,
  action TEXT NOT NULL,
  minute TEXT NOT NULL,
  minute_count INTEGER NOT NULL,
  day_count INTEGER NOT NULL,
  PRIMARY KEY (day, visitor, action)
);
