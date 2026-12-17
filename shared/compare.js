// Comparison rule: the order of the rows in the result table.
// This module is pure. It runs in the browser, in Pages Functions and in Node.

/**
 * @typedef {object} RowResult
 * @property {string} shop  The origin of the shop, for example "https://voltaudio-shop.pages.dev".
 * @property {"confirmed" | "unconfirmed" | "out_of_stock"} state
 * @property {string} [reason]  The reason for "unconfirmed", from the contract.
 * @property {object} [statement]  The verified statement for "confirmed" and "out_of_stock".
 *
 * A RowResult is the result of verifyEnvelope plus the shop origin. The rows of one
 * comparison have different shop origins. Other fields stay on the row without change,
 * except group and filterReason, which rankRows sets again.
 *
 * @typedef {RowResult & { group: 1 | 2 | 3 | 4, filterReason?: "after_deadline" | "over_max_price" }} RankedRow
 */

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Return true for a "YYYY-MM-DD" text that names a real calendar date. */
export function isCalendarDate(value) {
  if (typeof value !== "string") return false;
  const match = DATE_PATTERN.exec(value);
  if (!match) return false;
  const [year, month, day] = match.slice(1).map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Return true when a confirmed row has a price and a delivery date that the rule can use. */
export function hasUsableOffer(row) {
  const statement = row.statement;
  if (!isPlainObject(statement) || !isPlainObject(statement.price)) return false;
  const amount = statement.price.amount_minor;
  // The buyer's max price is in EUR. A price in another currency cannot be compared.
  return (
    Number.isSafeInteger(amount) && amount > 0 && statement.price.currency === "EUR" && isCalendarDate(statement.delivery_date)
  );
}

function checkOptions(options) {
  const deadline = options?.deadline ?? null;
  const maxPriceMinor = options?.maxPriceMinor ?? null;
  if (deadline !== null && !isCalendarDate(deadline)) {
    throw new TypeError("rankRows: deadline must be null or a real date as YYYY-MM-DD");
  }
  if (maxPriceMinor !== null && !(Number.isSafeInteger(maxPriceMinor) && maxPriceMinor >= 0)) {
    throw new TypeError("rankRows: maxPriceMinor must be null or an integer that is 0 or more");
  }
  return { deadline, maxPriceMinor };
}

/**
 * Make the ranked copy of one row. A row that is not a usable confirmed offer, not
 * unconfirmed and not out_of_stock becomes unconfirmed with the reason bad_signature.
 * Thus a bad row can never get to group 1 or group 2.
 */
function rankOne(input, { deadline, maxPriceMinor }) {
  // A row from an earlier ranking gets its group and filterReason again.
  const { group, filterReason, ...row } = input;
  if (row.state === "confirmed" && hasUsableOffer(row)) {
    const { delivery_date: date, price } = row.statement;
    if (deadline !== null && date > deadline) return { ...row, group: 2, filterReason: "after_deadline" };
    if (maxPriceMinor !== null && price.amount_minor > maxPriceMinor) return { ...row, group: 2, filterReason: "over_max_price" };
    return { ...row, group: 1 };
  }
  if (row.state === "out_of_stock") return { ...row, group: 4 };
  if (row.state === "unconfirmed" && typeof row.reason === "string") return { ...row, group: 3 };
  const { statement, ...rest } = row;
  return { ...rest, state: "unconfirmed", reason: "bad_signature", group: 3 };
}

/** Compare two texts by UTF-16 code unit. The result does not depend on the locale. */
function compareText(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function compareRanked(a, b) {
  if (a.group !== b.group) return a.group - b.group;
  if (a.group <= 2) {
    const price = a.statement.price.amount_minor - b.statement.price.amount_minor;
    if (price !== 0) return price;
    // Dates as YYYY-MM-DD compare correctly as texts.
    const date = compareText(a.statement.delivery_date, b.statement.delivery_date);
    if (date !== 0) return date;
  }
  return compareText(a.shop, b.shop);
}

/**
 * Put the rows of a comparison in order.
 *
 * Groups from top to bottom:
 * 1. confirmed and in the buyer's limits;
 * 2. confirmed, but after the deadline (after_deadline) or over the max price (over_max_price);
 * 3. unconfirmed;
 * 4. out_of_stock.
 * When a row is after the deadline and over the max price, its filterReason is after_deadline.
 * In groups 1 and 2: lower price first, then earlier delivery date, then shop origin.
 * In groups 3 and 4: shop origin only. Origins compare by UTF-16 code unit.
 *
 * Each row must have a different shop origin. Thus the order is total and does not depend
 * on the order of the input. A confirmed price must be in EUR.
 * The limits filter only confirmed rows. A delivery on the deadline day and a price equal
 * to the max price are in the limits. null for a limit filters nothing.
 * The function does not change its input. It throws TypeError for wrong arguments.
 *
 * @param {RowResult[]} rows
 * @param {{ deadline: string | null, maxPriceMinor: number | null }} [options]
 * @returns {RankedRow[]}
 */
export function rankRows(rows, options) {
  if (!Array.isArray(rows)) throw new TypeError("rankRows: rows must be an array");
  const origins = new Set();
  // A for loop also sees the holes of a sparse array.
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (!isPlainObject(row) || typeof row.shop !== "string") {
      throw new TypeError("rankRows: each row must be an object with a shop origin");
    }
    if (origins.has(row.shop)) throw new TypeError(`rankRows: two rows have the shop origin ${row.shop}`);
    origins.add(row.shop);
  }
  const limits = checkOptions(options);
  return rows.map((row) => rankOne(row, limits)).sort(compareRanked);
}
