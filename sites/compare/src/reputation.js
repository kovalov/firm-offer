// The text of the "In ledger" cell: the promises of one shop and their outcomes.
//
// GET /ledger/promises gives count, kept, broken and overdue for the signed promises only,
// and the demo rows of the operator in the object demo { count, kept, broken }. The cell
// shows the two apart, and never as one score or a percentage: the numbers are small.
// An open promise has no outcome yet. The count comes from the totals of the answer, not
// from its list of promises, because the list stops at 50.
// This module has no imports, so the unit tests can load it in Node.

function promises(count) {
  return count === 1 ? "1 promise" : `${count} promises`;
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
 * Return the text of the ledger cell for one shop.
 *
 * summary: undefined or { status: "loading" | "error" }, or { status: "ok", count, kept,
 *   broken, overdue, demo } with the fields of GET /ledger/promises. An answer of the
 *   older ledger (demo: true, no counts of demo rows) gives only the count.
 */
export function reputationText(summary) {
  if (!summary || summary.status === "loading") return "…";
  if (summary.status === "error") return "Not available";
  const { demo } = summary;
  if (!isCounts(demo)) return promises(summary.count);

  let text;
  if (summary.count === 0) {
    text = "No signed promises yet";
  } else {
    text = `${promises(summary.count)}: ${summary.kept} kept, ${summary.broken} broken, ${openCount(summary)} open`;
    if (summary.overdue > 0) text += `, ${summary.overdue} overdue without an answer`;
  }
  if (demo.count > 0) text += ` · demo data: ${promises(demo.count)}, ${demo.kept} kept, ${demo.broken} broken`;
  return text;
}
