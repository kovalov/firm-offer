// The overdue rule of the ledger watchdog (watchdog.js).
//
// A delivery date has no time zone. The watchdog marks a promise only when its delivery date
// ended in every time zone. The last zone is UTC-12, where a date ends 36 hours after
// 00:00 UTC of that date. So a promise for 2026-12-20 becomes overdue at 2026-12-21T12:00Z.

export const OVERDUE_GRACE_MS = 36 * 60 * 60 * 1000;

// D1 permits 50 queries in one Worker invocation on the Free plan (a db.batch() is one
// query). One attempt of appendOutcome uses 5 to 6 queries, and a run uses 2 more. With no
// other writer, 3 marks use 20 queries at most. Each mark can make up to 5 attempts when
// other requests write the chain at the same time. If the retries reach the D1 limit, D1
// refuses the next query: the run logs the error and stops, each mark made so far stays
// complete (one transaction each), and the next run continues with the oldest promise.
export const WATCHDOG_BATCH = 3;

const DATE_TEXT = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Return the start of the date in UTC as milliseconds, or null when the text is not a calendar date.
 */
function dateStartMs(text) {
  if (typeof text !== "string" || !DATE_TEXT.test(text)) return null;
  const ms = Date.parse(`${text}T00:00:00Z`);
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== text) return null;
  return ms;
}

/**
 * Tell if a delivery date ended in every time zone at the time nowMs.
 *
 * :param deliveryDate: The delivery date of the offer as YYYY-MM-DD.
 * :param nowMs: The time as milliseconds since the epoch.
 * :returns: true when the date ended everywhere. false for a text that is not a calendar date.
 */
export function isOverdue(deliveryDate, nowMs) {
  const start = dateStartMs(deliveryDate);
  return start !== null && start + OVERDUE_GRACE_MS <= nowMs;
}

/**
 * Return the latest delivery date that is overdue at the time nowMs, as YYYY-MM-DD.
 * The SQL of the watchdog compares delivery dates with it as text.
 */
export function overdueCutoffDate(nowMs) {
  return new Date(nowMs - OVERDUE_GRACE_MS).toISOString().slice(0, 10);
}
