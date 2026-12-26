// The stored keys of the shops, for the two ledger routes that the server of a shop calls: delivery
// reports and stock changes. Anybody can send a false report that names a shop, and only the key
// shows that it is false. So the Worker sends at most one key request in KEY_INTERVAL_MS for each
// shop and uses the answer for all reports in that time. There is no limit for each address,
// because the servers of several shops can share one, and false reports would fill the limit of
// a correct shop.
//
// After a failed key request the reports wait too. If the Worker cannot always read the key file of a
// shop, put the key in SHOP_KEYS: such a shop needs no key request.
//
// The table shop_keys has one row for each shop. The row is in D1, because each copy of the Worker
// has its own memory. The other routes do not use these keys: they count the visitor.

import { log } from "./call-log.js";

export const KEY_INTERVAL_MS = 60_000;

// One statement checks and claims, so of several reports at the same time only one sends the key
// request. The claim removes the earlier keys: the shop can have removed one of them. A key request
// without an answer after its longest time never ended, so the next report can claim it.
const CLAIM = `
  INSERT INTO shop_keys (shop, requested_at, done, keys) VALUES (?1, ?2, 0, NULL)
  ON CONFLICT (shop) DO UPDATE SET requested_at = excluded.requested_at, done = 0, keys = NULL
  WHERE requested_at <= ?3 OR (done = 0 AND requested_at <= ?4)
  RETURNING shop`;

/**
 * Get the keys of a shop from the store, or with a key request when the last one is old.
 *
 * :param env: The Worker environment with DB.
 * :param shop: The shop origin. The caller checked that the ledger knows this shop.
 * :param kid: The id of the key that the report names.
 * :param request: Sends the key request. Returns the JWK Set, or null when it is not available.
 * :param requestMs: The longest time of a key request.
 * :param now: The time in milliseconds.
 * :returns: { keys, wait }. wait is the number of seconds to wait, or null. It is a number when the
 *   store does not have the key and it is too early for the next key request.
 */
export async function storedKeys(env, { shop, kid, request, requestMs, now = Date.now() }) {
  const runMs = requestMs + 1_000;
  let row;
  try {
    const claimed = await env.DB.prepare(CLAIM).bind(shop, now, now - KEY_INTERVAL_MS, now - runMs).first();
    row = claimed ? null : await env.DB.prepare("SELECT requested_at, done, keys FROM shop_keys WHERE shop = ?1").bind(shop).first();
  } catch (error) {
    // A fault of the store, such as a database without the table, must not stop the ledger.
    log("ledger_key_store_failed", { shop, message: String(error?.message ?? error) });
    return { keys: await request(), wait: null };
  }
  if (!row) {
    const keys = await request();
    await store(env, shop, now, keys);
    return { keys, wait: null };
  }
  const keys = row.keys === null ? null : JSON.parse(row.keys);
  if (Array.isArray(keys?.keys) && keys.keys.some((key) => key?.kid === kid)) return { keys, wait: null };
  // While a key request runs, its answer comes soon. Without this shorter time a sender that waits
  // for the end of the interval could meet the next request of a false report each time.
  const until = row.requested_at + (row.done ? KEY_INTERVAL_MS : runMs);
  return { keys: null, wait: Math.min(Math.max(1, Math.ceil((until - now) / 1000)), KEY_INTERVAL_MS / 1000) };
}

async function store(env, shop, requestedAt, keys) {
  try {
    // A later key request can have the row now. Its answer is newer.
    await env.DB.prepare("UPDATE shop_keys SET done = 1, keys = ?3 WHERE shop = ?1 AND requested_at = ?2")
      .bind(shop, requestedAt, keys === null ? null : JSON.stringify(keys))
      .run();
  } catch (error) {
    log("ledger_key_store_failed", { shop, message: String(error?.message ?? error) });
  }
}
