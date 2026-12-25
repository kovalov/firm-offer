-- The answer to the last key request for a shop that has no key in SHOP_KEYS. Only delivery
-- reports and stock changes use it (worker/src/shop-key-store.js), so false reports cannot cause
-- more than one key request a minute for one shop. requested_at is in milliseconds. done is 0
-- while the request runs. keys is the JSON of the JWK Set, or NULL while the
-- request runs and when the shop gave no key.
-- Without this table these two routes send a key request for each report.
CREATE TABLE IF NOT EXISTS shop_keys (
  shop TEXT PRIMARY KEY,
  requested_at INTEGER NOT NULL,
  done INTEGER NOT NULL,
  keys TEXT
);
