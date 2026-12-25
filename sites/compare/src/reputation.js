// The text of the "In ledger" cell: the promises of one shop and their outcomes.
//
// GET /ledger/promises gives count, kept, broken and overdue for the signed promises only, and
// the demo records in the object demo { count, kept, broken }. delivery { on_time, late, demo }
// counts the deliveries that the shop reported. The cell shows the signed promises and the demo
// data in two lines, and never as one score or a percentage: the numbers are small.
// An open promise has no outcome yet. The count comes from the totals of the answer, not
// from its list of promises, because the list stops at 50.
// The module imports only count-text.js, so the unit tests can load it in Node.

import { countText } from "./count-text.js";

function promises(count) {
  return countText(count, "promise");
}

function isCounts(value) {
  return value !== null && typeof value === "object" && Number.isSafeInteger(value.count);
}

/**
 * Return the number of signed promises without an outcome: never less than 0.
 */
export function openCount({ count, kept, broken, overdue = 0 }) {
  return Math.max(0, count - kept - broken - (overdue || 0));
}

/**
 * Return the part of a line about the reported deliveries, or "" when the shop reported none.
 */
function deliveryText(delivery) {
  if (!delivery || delivery.on_time + delivery.late === 0) return "";
  return `, delivery reported by the shop: ${delivery.on_time} on time, ${delivery.late} late`;
}

/**
 * Return the two lines of the ledger cell for one shop: { signed, demo }. demo is null when the
 * shop has no demo records.
 *
 * summary: undefined or { status: "loading" | "error" }, or { status: "ok", count, kept,
 *   broken, overdue, demo, delivery, waiting } with the fields of GET /ledger/promises (waiting is
 *   watchdog.waiting: open promises whose delivery date is over). An answer of the
 *   older ledger (demo: true, no counts of demo rows) gives only the count.
 */
export function reputationLines(summary) {
  if (!summary || summary.status === "loading") return { signed: "…", demo: null };
  if (summary.status === "error") return { signed: "Not available", demo: null };
  const { demo, delivery } = summary;
  if (!isCounts(demo)) return { signed: promises(summary.count), demo: null };

  let text;
  if (summary.count === 0) {
    text = "No signed promises yet";
  } else {
    text = `${promises(summary.count)}: ${summary.kept} kept, ${summary.broken} broken, ${openCount(summary)} open`;
    text += deliveryText(delivery);
    if (summary.overdue > 0) text += `, ${summary.overdue} overdue (no reported outcome)`;
    if (summary.waiting > 0) text += `, ${summary.waiting} of the open ones past the delivery date`;
  }
  if (demo.count === 0) return { signed: text, demo: null };
  return { signed: text, demo: `Demo data, not counted above: ${promises(demo.count)}, ${demo.kept} kept, ${demo.broken} broken${deliveryText(delivery?.demo)}` };
}
