// The limit of writes for one visitor. The signing shops (shop-server/handlers.js) use it for
// new offers, and the ledger (worker/src/ledger.js) for promises and signed answers. Each of
// these requests adds rows to a D1 database, and anybody can send them without a sign-in. The
// Worker also counts the requests for the key of a shop that the MCP tool verify_offer
// (worker/src/mcp.js) causes: they go to an address that the caller chose. Delivery reports and
// stock changes have a limit for each shop instead (worker/src/shop-key-store.js).
//
// Each action has its own count for each visitor: DEFAULT_PER_MINUTE in one minute and
// DEFAULT_PER_DAY in one UTC day. The environment can change the two numbers:
// VISITOR_WRITES_PER_MINUTE and VISITOR_WRITES_PER_DAY. One full request on the comparison site
// makes one offer and one set of delivery options at each shop, so 300 a day are many more
// requests than a person makes, also when some people share one address.
//
// The table visitor_writes has one row for each visitor and action. visitor is a hash of the UTC
// day and the network address (visitorOfDay). The address is not stored.

import { visitorOfDay } from "./visitor-key.js";

export const TOO_MANY_REQUESTS = "too_many_requests";
const DEFAULT_PER_MINUTE = 30;
const DEFAULT_PER_DAY = 300;
const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;

// One statement checks and counts, so requests at the same time cannot go over a limit. Over a
// limit the WHERE is false: the row does not change and the statement returns no row.
const COUNT_WRITE = `
  INSERT INTO visitor_writes (day, visitor, action, minute, minute_count, day_count) VALUES (?1, ?2, ?3, ?4, 1, 1)
  ON CONFLICT (day, visitor, action) DO UPDATE SET
    minute_count = CASE WHEN minute = excluded.minute THEN minute_count + 1 ELSE 1 END,
    minute = excluded.minute,
    day_count = day_count + 1
  WHERE day_count < ?6 AND (minute <> excluded.minute OR minute_count < ?5)
  RETURNING day_count`;

function positiveInteger(value, fallback) {
  const number = Number(value ?? fallback);
  return Number.isSafeInteger(number) && number > 0 ? number : fallback;
}

function secondsToNext(now, periodMs) {
  return Math.ceil((periodMs - (now.getTime() % periodMs)) / 1000);
}

/**
 * Count one write of the visitor. Return null when the write is allowed, or the number of
 * seconds to wait (for Retry-After) when the visitor is over a limit.
 *
 * A fault of the count, such as a database without the table, allows the write: the limit must
 * not stop the shop or the ledger.
 *
 * :param env: The environment with DB.
 * :param request: The request, with the CF-Connecting-IP header that Cloudflare sets.
 * :param action: The name of the count, such as "offers".
 * :param now: The time of the request.
 */
export async function countWrite(env, request, action, now) {
  try {
    const time = now.toISOString();
    const day = time.slice(0, 10);
    const visitor = await visitorOfDay(request, now);
    const perDay = positiveInteger(env.VISITOR_WRITES_PER_DAY, DEFAULT_PER_DAY);
    const counted = await env.DB.prepare(COUNT_WRITE)
      .bind(day, visitor, action, time.slice(0, 16), positiveInteger(env.VISITOR_WRITES_PER_MINUTE, DEFAULT_PER_MINUTE), perDay)
      .first();
    if (counted) {
      // The first write of a visitor in a day also removes the rows of earlier days.
      if (counted.day_count === 1) await env.DB.prepare("DELETE FROM visitor_writes WHERE day < ?1").bind(day).run();
      return null;
    }
    const row = await env.DB.prepare("SELECT day_count FROM visitor_writes WHERE day = ?1 AND visitor = ?2 AND action = ?3")
      .bind(day, visitor, action)
      .first();
    // Without a row there is no count over a limit.
    if (!row) return null;
    return secondsToNext(now, row.day_count >= perDay ? DAY_MS : MINUTE_MS);
  } catch (failure) {
    console.error(`Write not counted: ${failure?.message ?? "unknown"}`);
    return null;
  }
}
