// Explanation guard: the model explains the result in words, but it must not state a price
// or a date that the code did not verify. This module is pure. It runs in the browser,
// in Pages Functions and in Node.
//
// The model gets no prices and no dates (check_offers returns states and reasons only),
// so each number in its text is suspect. The guard keeps a number only when it is:
// - a verified price of a confirmed row (groups 1 and 2), in a usual EUR format;
// - a verified delivery date of a confirmed row, in a usual date format;
// - a count of shops, from 0 to the number of rows, without a currency mark;
// - part of a name from the rows (item, alternative item, shop) or of a model name,
//   for example "SX-200" or "H3".
// For any other number, the guard replaces the full text with a summary from the rows.

import { hasUsableOffer } from "./compare.js";

const MONTH_NAMES = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH = String.raw`(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b\.?`;
const ORDINAL = String.raw`(?:st|nd|rd|th)?`;
const YEAR = String.raw`(?:,?\s+(\d{4})(?!\d))?`;
// "4 December 2026", "4th of Dec", "2 Dec."
const DAY_FIRST = new RegExp(String.raw`(?<![\p{L}\p{N}])(\d{1,2})${ORDINAL}\s+(?:of\s+)?${MONTH}${YEAR}`, "giu");
// "December 4", "Dec 4th, 2026"
const MONTH_FIRST = new RegExp(String.raw`(?<!\p{L})${MONTH}\s+(\d{1,2})${ORDINAL}(?![\p{L}\p{N}])${YEAR}`, "giu");

const NUMBER = /\d+(?:[.,:/-]\d+)*/g;
const OTHER_DIGIT = /(?![0-9])\p{Nd}/u;
const SPACE_IN_THOUSANDS = /(\d) (?=\d{3}(?!\d))/g;
const CURRENCY_BEFORE = /(?:[€$£₴]|(?<!\p{L})(?:eur|usd|uah|gbp))[\s-]*$/iu;
const CURRENCY_AFTER = /^\s*(?:[€$£₴]|(?:eur|euros?|usd|uah|gbp|грн)(?!\p{L}))/iu;
const ORDINAL_AFTER = /^(?:st|nd|rd|th)(?!\p{L})/iu;

const REASON_TEXT = {
  no_offer_ref: "the shop gave no signed offer",
  offer_not_found: "the offer was not found",
  bad_signature: "the signed offer did not pass the check",
  expired: "the offer expired",
  wrong_shop: "the offer came from a different shop",
  key_unavailable: "the key of the shop was not available",
  shop_unreachable: "the shop did not answer",
  consent_declined: "you did not let the site ask this shop",
  skipped_by_runtime: "the assistant did not get to this shop in time",
};
const FILTER_TEXT = {
  after_deadline: "delivery after your deadline",
  over_max_price: "price over your maximum",
};

const pad = (n) => String(n).padStart(2, "0");

function isVerified(row) {
  return row.state === "confirmed" && hasUsableOffer(row);
}

/** All usual EUR text forms of a price in minor units, for example 420000 → "4,200.00", "4 200" and more. */
function priceForms(amountMinor) {
  const units = String(Math.floor(amountMinor / 100));
  const cents = pad(amountMinor % 100);
  const forms = new Set();
  for (const group of ["", ",", "."]) {
    const whole = units.replace(/\B(?=(\d{3})+(?!\d))/g, group);
    if (amountMinor % 100 === 0) forms.add(whole);
    for (const decimal of [".", ","]) {
      if (decimal !== group) forms.add(`${whole}${decimal}${cents}`);
    }
  }
  return forms;
}

/** All usual numeric text forms of a "YYYY-MM-DD" date. */
function dateForms(date) {
  const [y, m, d] = date.split("-").map(Number);
  const forms = new Set([`${y}-${pad(m)}-${pad(d)}`, `${y}/${pad(m)}/${pad(d)}`, `${y}.${pad(m)}.${pad(d)}`]);
  for (const sep of [".", "/", "-"]) {
    for (const day of [String(d), pad(d)]) {
      for (const month of [String(m), pad(m)]) {
        for (const [a, b] of [[day, month], [month, day]]) {
          forms.add(`${a}${sep}${b}`);
          forms.add(`${a}${sep}${b}${sep}${y}`);
        }
      }
    }
  }
  return forms;
}

function hostOf(origin) {
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
}

function shopLabel(row) {
  return typeof row.shopName === "string" && row.shopName.trim() !== "" ? row.shopName.trim() : hostOf(row.shop);
}

/** Names from the rows. Digits in these names are not prices or dates. */
function namesOf(rows) {
  const names = new Set();
  const add = (value) => {
    if (typeof value === "string" && value.trim() !== "") names.add(value.normalize("NFKC").trim());
  };
  for (const row of rows) {
    add(row.shop);
    add(hostOf(row.shop));
    add(row.shopName);
    const statement = row.statement;
    if (statement && typeof statement === "object") {
      for (const item of [statement.item, statement.alternative]) {
        if (item && typeof item === "object") {
          add(item.title);
          add(item.id);
        }
      }
    }
  }
  // Longer names first, so that a long name is not cut by a shorter one.
  return [...names].sort((a, b) => b.length - a.length);
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Return true when every number in the text comes from the verified rows. */
function hasOnlyVerifiedNumbers(text, rows) {
  let rest = text.normalize("NFKC");
  if (OTHER_DIGIT.test(rest)) return false;

  for (const name of namesOf(rows)) rest = rest.replace(new RegExp(escapeRegExp(name), "giu"), " ");

  const verified = rows.filter(isVerified);
  const prices = new Set(verified.flatMap((row) => [...priceForms(row.statement.price.amount_minor)]));
  const dates = new Set(verified.flatMap((row) => [...dateForms(row.statement.delivery_date)]));
  const days = verified.map((row) => row.statement.delivery_date.split("-").map(Number));

  // Dates with a month name: the day, the month and the year (when given) must match a verified date.
  let ok = true;
  const checkNamedDate = (day, monthName, year) => {
    const month = MONTH_NAMES.indexOf(monthName.slice(0, 3).toLowerCase()) + 1;
    const found = days.some(([y, m, d]) => m === month && d === Number(day) && (year === undefined || y === Number(year)));
    if (!found) ok = false;
    return " ";
  };
  rest = rest.replace(DAY_FIRST, (_, day, monthName, year) => checkNamedDate(day, monthName, year));
  rest = rest.replace(MONTH_FIRST, (_, monthName, day, year) => checkNamedDate(day, monthName, year));
  if (!ok) return false;

  rest = rest.replace(SPACE_IN_THOUSANDS, "$1");
  for (const match of rest.matchAll(NUMBER)) {
    const token = match[0];
    const before = rest.slice(0, match.index);
    const after = rest.slice(match.index + token.length);
    const marked = CURRENCY_BEFORE.test(before) || CURRENCY_AFTER.test(after);
    if (prices.has(token)) continue;
    if (marked) return false;
    // Digits attached to a capital letter, or after a word and a hyphen, are part of a model
    // name, for example "H3", "XM5", "SX-200" or "1000XM5". Digits attached to lowercase
    // letters, for example "costs179" or "179k", get the full check.
    const ordinal = ORDINAL_AFTER.test(after);
    if (/(?:\p{Lu}|\p{L}-)$/u.test(before) || (!ordinal && /^\p{Lu}/u.test(after))) continue;
    if (dates.has(token)) continue;
    if (/^\d+$/.test(token) && Number(token) <= rows.length) continue;
    return false;
  }
  return true;
}

/** A summary of the rows, made by the code. It has no digits except digits in shop names. */
function summarize(rows) {
  if (rows.length === 0) return "No shop gave an answer.";
  const inGroup = (group) => rows.filter((row) => (group === 3 ? ![1, 2, 4].includes(row.group) : row.group === group));
  const sentences = ["The table shows the verified prices and dates."];
  const within = inGroup(1);
  if (within.length > 0) sentences.push(`Confirmed offers in your limits: ${within.map(shopLabel).join(", ")}.`);
  const outside = inGroup(2);
  if (outside.length > 0) {
    const parts = outside.map((row) => `${shopLabel(row)} (${FILTER_TEXT[row.filterReason] ?? "outside your limits"})`);
    sentences.push(`Confirmed offers outside your limits: ${parts.join(", ")}.`);
  }
  const unconfirmed = inGroup(3);
  if (unconfirmed.length > 0) {
    const parts = unconfirmed.map((row) => `${shopLabel(row)} (${REASON_TEXT[row.reason] ?? "the offer was not checked"})`);
    sentences.push(`Not confirmed: ${parts.join(", ")}.`);
  }
  const outOfStock = inGroup(4);
  if (outOfStock.length > 0) sentences.push(`Out of stock: ${outOfStock.map(shopLabel).join(", ")}.`);
  return sentences.join(" ");
}

/**
 * Check the explanation from the model against the ranked rows.
 *
 * Return { text, replaced: false } when each number in the text is a verified price,
 * a verified date, a count of shops or part of a name. Otherwise return a summary
 * from the rows as { text: <summary>, replaced: true }. Text that is not a string is
 * also replaced. The function throws TypeError when rows is not an array.
 *
 * @param {string} text
 * @param {import("./compare.js").RankedRow[]} rows
 * @returns {{ text: string, replaced: boolean }}
 */
export function guardExplanation(text, rows) {
  if (!Array.isArray(rows) || !rows.every((row) => row && typeof row === "object" && typeof row.shop === "string")) {
    throw new TypeError("guardExplanation: rows must be an array of ranked rows");
  }
  if (typeof text === "string" && hasOnlyVerifiedNumbers(text, rows)) return { text, replaced: false };
  return { text: summarize(rows), replaced: true };
}
