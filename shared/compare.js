// Comparison rule: the order of the rows in the result table.
// This module is pure. It runs in the browser, in Pages Functions and in Node.

import { OFFER_TERMS, deliveryBeforeOffer } from "./offer.js";

/**
 * @typedef {object} RowResult
 * @property {string} shop  The origin of the shop, for example "https://voltaudio-shop.pages.dev".
 * @property {"confirmed" | "unconfirmed" | "out_of_stock"} state
 * @property {string} [reason]  The reason for "unconfirmed", from the contract.
 * @property {string} [refused]  The reason of the shop's signed refusal to reserve a confirmed offer.
 * @property {object} [statement]  The verified statement for "confirmed" and "out_of_stock".
 *
 * A RowResult is the result of verifyEnvelope plus the shop origin. The rows of one
 * comparison have different shop origins. Other fields stay on the row without change,
 * except group and filterReason, which rankRows sets again.
 *
 * @typedef {RowResult & { group: 1 | 2 | 3 | 4, filterReason?: "after_deadline" | "over_max_price" }} RankedRow
 */

// The currency of the buyer's maximum price.
export const CURRENCY = "EUR";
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
    Number.isSafeInteger(amount) && amount > 0 && statement.price.currency === CURRENCY && isCalendarDate(statement.delivery_date)
  );
}

/**
 * Return why the page cannot compare a verified statement, or null: "delivery_before_offer" or
 * "currency_mismatch". The page asks this before it makes the row, so that the table, the
 * model and the ledger button get the same state.
 */
export function offerFault(statement) {
  if (statement.kind !== "offer") return null;
  if (deliveryBeforeOffer(statement)) return "delivery_before_offer";
  return statement.price.currency === CURRENCY ? null : "currency_mismatch";
}

/** The key of a refused offer: another shop can use the same offer code. */
export const refusalKey = (shop, ref) => `${shop} ${ref}`;

/**
 * Mark each confirmed row whose offer the shop refused to reserve, and remove an old mark from
 * the other rows: a row can get another offer of its shop. refusals: Map refusalKey -> reason.
 * Return a new Map. The function does not change its input.
 */
export function withRefusals(rows, refusals) {
  return new Map([...rows].map(([origin, row]) => {
    const refused = row.state === "confirmed" ? refusals.get(refusalKey(origin, row.ref)) : undefined;
    if (row.refused === refused) return [origin, row];
    const { refused: old, ...rest } = row;
    return [origin, refused ? { ...rest, refused } : rest];
  }));
}

const isUsableDeadline = (deadline) => deadline === null || isCalendarDate(deadline);
const isUsablePrice = (price) => price === null || (Number.isSafeInteger(price) && price >= 0);

/**
 * Drop each limit that rankRows refuses and keep the other one.
 * Return { limits, dropped }, where dropped has the names of the limits that are not used.
 */
export function usableLimits({ deadline = null, maxPriceMinor = null }) {
  const limits = { deadline: isUsableDeadline(deadline) ? deadline : null, maxPriceMinor: isUsablePrice(maxPriceMinor) ? maxPriceMinor : null };
  const dropped = [];
  if (limits.deadline !== deadline) dropped.push("deadline");
  if (limits.maxPriceMinor !== maxPriceMinor) dropped.push("maxPriceMinor");
  return { limits, dropped };
}

function checkOptions(options, name = "rankRows") {
  const deadline = options?.deadline ?? null;
  const maxPriceMinor = options?.maxPriceMinor ?? null;
  if (!isUsableDeadline(deadline)) {
    throw new TypeError(`${name}: deadline must be null or a real date as YYYY-MM-DD`);
  }
  if (!isUsablePrice(maxPriceMinor)) {
    throw new TypeError(`${name}: maxPriceMinor must be null or an integer that is 0 or more`);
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
    if (row.refused) return { ...row, group: 3 };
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
 * 3. unconfirmed, and a confirmed offer that the shop then refused to reserve (row.refused);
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

// Option set rules for the delivery options round.

/**
 * @typedef {RowResult & { state: "confirmed", statement: object, ref: string, envelope: object }} Option
 *
 * An Option is a verified signed offer of one shop. Other fields, for example trust badges,
 * stay on the option without change.
 */

// The order of the shop terms in a set. The page stores the terms word, but never shows it.
const TERMS_ORDER = OFFER_TERMS;
const MAX_SET_SIZE = 3;

/** Return true when an option is a confirmed offer with a usable price and date. */
function isUsableOption(option) {
  return isPlainObject(option) && option.state === "confirmed" && option.statement?.kind === "offer" && hasUsableOffer(option);
}

/**
 * Select the members of the option set of an anchor offer.
 *
 * The anchor is the standard option. Its ref is the code of the set. The function checks
 * the anchor first, then the candidates in their order. A member must be a confirmed usable
 * offer with statement.set equal to anchor.ref and statement.ref equal to its ref. Its shop,
 * item id and city must be equal to the anchor's. A member must have the terms express,
 * standard or economy. The function keeps the first member for each ref and for each terms.
 * The result has 3 members or less, in the order express, standard, economy.
 * An anchor that is not a confirmed usable offer gives no member.
 *
 * @param {Option} anchor
 * @param {Option[]} candidates
 * @returns {Option[]}
 */
export function setMembers(anchor, candidates) {
  if (!isUsableOption(anchor) || typeof anchor.ref !== "string") return [];
  const base = anchor.statement;
  const byTerms = new Map();
  const refs = new Set();
  for (const candidate of [anchor, ...(Array.isArray(candidates) ? candidates : [])]) {
    if (!isUsableOption(candidate)) continue;
    const { statement } = candidate;
    if (statement.set !== anchor.ref || statement.ref !== candidate.ref) continue;
    if (statement.shop !== base.shop || statement.city !== base.city) continue;
    if (!isPlainObject(statement.item) || !isPlainObject(base.item) || statement.item.id !== base.item.id) continue;
    if (!TERMS_ORDER.includes(statement.terms)) continue;
    if (refs.has(candidate.ref) || byTerms.has(statement.terms)) continue;
    refs.add(candidate.ref);
    byTerms.set(statement.terms, candidate);
  }
  return TERMS_ORDER.filter((terms) => byTerms.has(terms))
    .map((terms) => byTerms.get(terms))
    .slice(0, MAX_SET_SIZE);
}

/** Count the buyer's limits that an option breaks: 0, 1 or 2. */
function brokenLimits(option, { deadline, maxPriceMinor }) {
  const { delivery_date: date, price } = option.statement;
  let count = 0;
  if (deadline !== null && date > deadline) count += 1;
  if (maxPriceMinor !== null && price.amount_minor > maxPriceMinor) count += 1;
  return count;
}

/**
 * Pick one option of a set for the buyer's limits.
 *
 * Options in the limits come first. When no option is in the limits, the option with fewer
 * broken limits comes first. Then the lower price wins, then the earlier date, then the
 * ref by UTF-16 code unit. With no limits the cheapest option wins.
 * The result does not depend on the order of the input.
 * The function throws TypeError for an empty list, an option that is not a confirmed usable
 * offer, or bad limits.
 *
 * @param {Option[]} options
 * @param {{ deadline: string | null, maxPriceMinor: number | null }} limits
 * @returns {Option}
 */
export function pickOption(options, limits) {
  if (!Array.isArray(options) || options.length === 0) {
    throw new TypeError("pickOption: options must be an array with one option or more");
  }
  for (let i = 0; i < options.length; i += 1) {
    if (!isUsableOption(options[i]) || typeof options[i].ref !== "string") {
      throw new TypeError("pickOption: each option must be a confirmed offer with a price in EUR and a date");
    }
  }
  const checked = checkOptions(limits, "pickOption");
  let best = options[0];
  for (const option of options.slice(1)) {
    if (compareOptions(option, best, checked) < 0) best = option;
  }
  return best;
}

function compareOptions(a, b, limits) {
  const broken = brokenLimits(a, limits) - brokenLimits(b, limits);
  if (broken !== 0) return broken;
  const price = a.statement.price.amount_minor - b.statement.price.amount_minor;
  if (price !== 0) return price;
  const date = compareText(a.statement.delivery_date, b.statement.delivery_date);
  if (date !== 0) return date;
  return compareText(a.ref, b.ref);
}

/**
 * Give the label of a chosen option from its verified numbers.
 * "cheapest": no other option has a lower price.
 * "fastest": another option has a lower price, but no other option has an earlier date.
 * "chosen": all other cases.
 *
 * @param {Option} chosen
 * @param {Option[]} options
 * @returns {"cheapest" | "fastest" | "chosen"}
 */
export function optionLabel(chosen, options) {
  const { price, delivery_date: date } = chosen.statement;
  if (!options.some((option) => option.statement.price.amount_minor < price.amount_minor)) return "cheapest";
  if (!options.some((option) => option.statement.delivery_date < date)) return "fastest";
  return "chosen";
}

/**
 * Return true when an option belongs to the row of a shop origin.
 * The option must name the same shop. It must also have the same item id and city as the
 * statement of the previous row. A previous row without a statement can keep the item and
 * the city of its old offer in its own item and city fields (an expired row does). Then
 * the option must match them. A row without a statement and without these fields has
 * nothing to compare. setMembers already made the option match the anchor of its set.
 */
function isBoundTo(option, origin, previousRow) {
  const { statement } = option;
  if (statement.shop !== origin) return false;
  const previous = isPlainObject(previousRow?.statement)
    ? previousRow.statement
    : isPlainObject(previousRow) && (Object.hasOwn(previousRow, "item") || Object.hasOwn(previousRow, "city"))
      ? previousRow
      : null;
  if (previous === null) return true;
  return isPlainObject(previous.item) && previous.item.id === statement.item.id && previous.city === statement.city;
}

/**
 * Merge the rows of the options round into the rows of the first round.
 *
 * For each previous row:
 * 1. If its origin is in locked, the row stays. The buyer reserved it or wrote it to the ledger.
 * 2. If the round row is confirmed and its options have one member of its set or more,
 *    the function picks one member. The member must name the row origin as its shop. Its
 *    item id and city must be equal to those of the previous statement, if there is one.
 *    Then the member replaces the statement, ref and envelope. The row keeps only the set
 *    members as its options. It also gets optionCount and optionLabel.
 *    Other fields of the round row stay.
 * 3. Else the row stays and its origin goes into kept.
 * Origins that only the round has get no row. An out_of_stock round row never replaces a
 * confirmed row. The function does not change its input. It throws TypeError for bad limits only.
 *
 * @param {Map<string, RowResult>} previous
 * @param {Map<string, RowResult>} round
 * @param {{ deadline: string | null, maxPriceMinor: number | null }} limits
 * @param {Set<string>} locked
 * @returns {{ rows: Map<string, RowResult>, kept: string[] }}
 */
export function mergeOptionRows(previous, round, limits, locked) {
  const checked = checkOptions(limits, "mergeOptionRows");
  const rows = new Map();
  const kept = [];
  for (const [origin, row] of previous) {
    if (locked?.has(origin)) {
      rows.set(origin, row);
      continue;
    }
    const roundRow = round?.get(origin);
    let options = [];
    // An empty list means that the page could not read the set: the row stays.
    if (isPlainObject(roundRow) && roundRow.state === "confirmed" && Array.isArray(roundRow.options) && roundRow.options.length > 0) {
      // The round row is the standard option and the anchor of the set.
      // The anchor has no options field, so a member never holds the option list.
      const { options: candidates, ...anchor } = roundRow;
      options = setMembers(anchor, candidates);
    }
    const chosen = options.length ? pickOption(options, checked) : null;
    if (!chosen || !isBoundTo(chosen, origin, row)) {
      rows.set(origin, row);
      kept.push(origin);
      continue;
    }
    rows.set(origin, {
      ...roundRow,
      statement: chosen.statement,
      ref: chosen.ref,
      envelope: chosen.envelope,
      // The proof of the check (trust badge) must be the proof of the chosen offer.
      ...(Object.hasOwn(chosen, "key") ? { key: chosen.key } : {}),
      ...(Object.hasOwn(chosen, "verifiedAt") ? { verifiedAt: chosen.verifiedAt } : {}),
      // The row keeps only the set members, so the count and the list agree.
      options,
      optionCount: options.length,
      optionLabel: optionLabel(chosen, options),
    });
  }
  return { rows, kept };
}
