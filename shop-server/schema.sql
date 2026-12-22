-- The D1 schema of a signing shop. Each statement is safe to run again.

-- The catalog with live stock. delivery_days is JSON: { "<city>": <days> }.
CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  price_minor INTEGER NOT NULL CHECK (price_minor > 0),
  stock INTEGER NOT NULL CHECK (stock >= 0),
  delivery_days TEXT NOT NULL,
  alternative_id TEXT
);

-- Each signed offer. envelope is the JSON envelope that GET /api/offers/:ref returns.
CREATE TABLE IF NOT EXISTS offers (
  ref TEXT PRIMARY KEY,
  envelope TEXT NOT NULL,
  created_at TEXT NOT NULL
);
-- The handlers look offers up by item and by set of delivery options (shop-server/handlers.js).
-- Without these indexes each such query reads all offers. The expressions must stay the same
-- as in the queries, or SQLite does not use the index.
CREATE INDEX IF NOT EXISTS offers_item ON offers (json_extract(envelope, '$.statement.item.id'));
CREATE INDEX IF NOT EXISTS offers_set ON offers (json_extract(envelope, '$.statement.set'));
CREATE INDEX IF NOT EXISTS offers_time ON offers (created_at);

-- The stock changes of demo items that visitors made in "Shop owner (demo)". source is always
-- "demo-owner". visitor is a hash of the UTC day and the network address, for the limits.
CREATE TABLE IF NOT EXISTS demo_stock_changes (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL,
  stock INTEGER NOT NULL,
  source TEXT NOT NULL,
  visitor TEXT NOT NULL,
  changed_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS demo_stock_changes_time ON demo_stock_changes (changed_at);

-- The signed reports of deliveries of demo items (POST /api/demo/delivery). One report for each
-- offer at most: the first one is final, and a repeated request gets the same report again.
-- envelope is the signed report. visitor is a hash as in demo_stock_changes, for the limits.
CREATE TABLE IF NOT EXISTS delivery_reports (
  ref TEXT PRIMARY KEY,
  envelope TEXT NOT NULL,
  visitor TEXT NOT NULL,
  reported_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS delivery_reports_time ON delivery_reports (reported_at);

-- Reservations (Task 7). One reservation for each offer at most. A reservation holds one
-- unit of the offer's item from created_at for RESERVATION_HOLD_MINUTES. The item comes
-- from the stored envelope of the offer, so this table needs no item column. A stock change in
-- "Shop owner (demo)" ends the holds of its item: it moves their created_at back by the hold time.
CREATE TABLE IF NOT EXISTS reservations (
  id TEXT PRIMARY KEY,
  ref TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS reservations_time ON reservations (created_at);

-- Who made each reservation, for the limit of open reservations for one visitor. visitor is a
-- hash of the UTC day and the network address, as in demo_stock_changes. This is a table of its
-- own, because the reservations table of a running shop cannot get a column with a statement
-- that is safe to run again. Apply this file to the production database before the deploy.
CREATE TABLE IF NOT EXISTS reservation_visitors (
  reservation_id TEXT PRIMARY KEY,
  visitor TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS reservation_visitors_visitor ON reservation_visitors (visitor);

-- How many offers (action "offers") and sets of delivery options ("offer-options") each visitor
-- made, for the limits in shared/write-limit.js. visitor is a hash of the UTC day and the network
-- address. minute is the minute of the last write. Rows of earlier days are removed. Without this
-- table the shop still signs offers, but without these limits.
CREATE TABLE IF NOT EXISTS visitor_writes (
  day TEXT NOT NULL,
  visitor TEXT NOT NULL,
  action TEXT NOT NULL,
  minute TEXT NOT NULL,
  minute_count INTEGER NOT NULL,
  day_count INTEGER NOT NULL,
  PRIMARY KEY (day, visitor, action)
);
