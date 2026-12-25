// Explanation guard: the model explains the result in words, but it must not state a price
// or a date that the code did not verify, or a state of a shop that the table does not show.
// This module is pure. It runs in the browser,
// in Pages Functions and in Node.
//
// The model gets no prices and no dates (check_offers returns states and reasons only),
// so each number in its text is suspect. The guard keeps a number only when it is:
// - a verified price of a confirmed row (groups 1 and 2), in a usual EUR format;
// - a verified delivery date of a confirmed row, in a usual date format;
// - a count of shops, from 0 to the number of rows, without a currency mark, as an ordinal
//   or before a word such as "shops", "offers" or "of";
// - part of a name from the rows (shop origin, host, shop name, and item names of confirmed
//   and out_of_stock rows), when the name has a letter;
// - digits right after a capital letter, or a capital letter and a hyphen, without a currency
//   mark: a model name such as "H3" or "WH-1000XM5".
// A price or a date followed by a magnitude ("189k", "189 thousand", "189 grand") is not kept.
// The amount of a verified price with another currency ("$189") is not kept.
// A price or a date in words ("ninety-nine euros", "tomorrow") must also come from a confirmed
// row: spelled-numbers.js has the rules.
// Before the check, the text is normalized with NFKC and loses its invisible format characters.
// For any other number, the guard replaces the full text with a summary from the rows.
//
// The guard also compares the words about the state of a shop ("Corner Gadget is confirmed",
// "two shops made firm offers") with the rows: status-claims.js reads them. A claim that does
// not agree with the rows replaces the full text.

import { hasUsableOffer } from "./compare.js";
import { OTHER_CURRENCY_AFTER, OTHER_CURRENCY_BEFORE, hasOnlySignedWords, isDayOfMonth } from "./spelled-numbers.js";
import { statusClaims } from "./status-claims.js";

const MONTH_NAMES = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH = String.raw`(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b\.?`;
const ORDINAL = String.raw`(?:st|nd|rd|th)?`;
const YEAR = String.raw`(?:,?\s+(\d{4})(?!\d))?`;
// "4 December 2026", "4th of Dec", "2 Dec."
const DAY_FIRST = new RegExp(String.raw`(?<![\p{L}\p{N}])(\d{1,2})${ORDINAL}\s+(?:of\s+)?${MONTH}${YEAR}`, "giu");
// "December 4", "Dec 4th, 2026"
const MONTH_FIRST = new RegExp(String.raw`(?<!\p{L})${MONTH}\s+(\d{1,2})${ORDINAL}(?![\p{L}\p{N}])${YEAR}`, "giu");

const NUMBER = /\d+(?:[.,:/-]\d+)*/g;
const OTHER_NUMBER = /(?![0-9])\p{N}/u;
const INVISIBLE = /\p{Cf}/gu;
const MARK_AFTER_DIGIT = /\d\p{M}/u;
const MARKDOWN_MARKS = /[*_`~]/g;
const LETTER = /\p{L}/u;
const SPACE_IN_THOUSANDS = /(\d) (?=\d{3}(?!\d))/g;
const CURRENCY_BEFORE = /(?:[€$£₴]|(?<!\p{L})(?:eur|usd|uah|gbp))[\s-]*$/iu;
// Three capital letters right before the digits are a currency code, for example "CHF179".
const CODE_BEFORE = /(?<!\p{L})\p{Lu}{3}-?$/u;
const CURRENCY_AFTER = /^\s*(?:[€$£₴]|(?:eur|euros?|usd|uah|gbp|грн)(?!\p{L}))/iu;
// "189k", "189th", "189 thousand": the number is not the price itself.
const MAGNITUDE_AFTER = /^(?:\p{L}|[\s-]+(?:hundred|thousand|million|billion|grand|bn|k|m|cents?)(?!\p{L}))/iu;
// A digit run right after a capital letter, or after a capital letter and a hyphen, is part
// of a model name, for example "H3", "XM5" or "WH-1000".
// A small number is a count of shops only before one of these words, or as an ordinal
// ("1st", "2nd"). "3 dollars", "3 hundred", "3%" and "3 days" are not counts.
const ORDINAL_AFTER = /^(?:st|nd|rd|th)(?!\p{L})/iu;
const COUNT_NOUN_AFTER = /^[\s-]+(?:shops?|stores?|sellers?|retailers?|offers?|sites?|of|out)(?!\p{L})/iu;
const MODEL_NAME_BEFORE = /\p{Lu}-?$/u;

const REASON_TEXT = {
  no_offer_ref: "the shop gave no signed offer",
  not_sold: "the shop does not sell this product",
  too_many_requests: "the shop got too many requests from you",
  offer_not_found: "the offer was not found",
  bad_signature: "the signed offer did not pass the check",
  expired: "the offer expired",
  not_yet_valid: "the shop signed the offer with a time in the future",
  wrong_shop: "the offer came from a different shop",
  city_mismatch: "the signed offer is for another delivery city",
  item_mismatch: "the signed offer is for an item that does not match your product",
  currency_mismatch: "the price is not in EUR",
  delivery_before_offer: "the signed delivery date is before the day of the offer",
  refused: "the shop refused the reservation",
  key_unavailable: "the key of the shop was not available",
  shop_unreachable: "the shop did not answer",
  not_asked: "the assistant did not ask this shop",
  consent_declined: "you did not let the site ask this shop",
  skipped_by_runtime: "the assistant did not get to this shop in time",
};
const FILTER_TEXT = {
  after_deadline: "delivery after your deadline",
  over_max_price: "price over your maximum",
};

const pad = (n) => String(n).padStart(2, "0");

function isVerified(row) {
  return row.state === "confirmed" && !row.refused && hasUsableOffer(row);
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

/** Normalize text for the check: NFKC, and no invisible format characters. */
function clean(text) {
  return text.normalize("NFKC").replace(INVISIBLE, "");
}

/**
 * Make each run of spaces and hyphens short. The check reads only the last characters before a
 * number, so a long run could hide a currency mark.
 */
function shortGaps(text) {
  return text.replace(/[\s-]{2,}/g, (run) => {
    if (run.includes("\n")) return "\n";
    if (!run.includes("-")) return " ";
    return /\s/.test(run) ? " - " : "-";
  });
}

/** The shop name when it has a letter, else the host. A name of digits only could hide a price. */
function shopLabel(row) {
  const name = typeof row.shopName === "string" ? row.shopName.trim() : "";
  return LETTER.test(clean(name)) ? name : hostOf(row.shop);
}

/**
 * Names from the rows. Digits in these names are not prices or dates. A name must have a
 * letter, because a name of digits only, for example the item id "200", could hide a price.
 * The shop origin and host are names also, because the summary can show the host.
 * Item names come only from rows with a verified statement.
 */
function namesOf(rows) {
  const names = new Set();
  const add = (value, needsLetter = true) => {
    if (typeof value !== "string") return;
    const name = clean(value).trim();
    if (name !== "" && (!needsLetter || LETTER.test(name))) names.add(name);
  };
  for (const row of rows) {
    add(row.shop, false);
    add(hostOf(row.shop), false);
    add(row.shopName);
    const statement = row.statement;
    if ((row.state === "confirmed" || row.state === "out_of_stock") && statement && typeof statement === "object") {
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
  let rest = clean(text);
  // A name is hidden only as a full word: "Halo 1" does not hide the start of "Halo 11".
  for (const name of namesOf(rows)) {
    rest = rest.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(name)}(?![\\p{L}\\p{N}])`, "giu"), " ");
  }
  // Read the text without its Markdown marks, and also with a space for each mark. The first
  // reading finds "**to**morrow". The second one finds "PRICE_179", which is no model name.
  return ["", " "].every((gap) => hasOnlySignedNumbers(shortGaps(rest.replace(MARKDOWN_MARKS, gap)), rows));
}

/** The check of hasOnlyVerifiedNumbers for a text without names and Markdown marks. */
function hasOnlySignedNumbers(text, rows) {
  let rest = text;
  // Numbers in other scripts, and numeral symbols such as "❶", are not checked: replace the text.
  if (OTHER_NUMBER.test(rest)) return false;
  // A mark after a digit, for example U+034F or U+FE0F, can join digits that look like one number.
  if (MARK_AFTER_DIGIT.test(rest)) return false;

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

  if (!hasOnlySignedWords(rest.replace(/[\u2010-\u2015]/g, "-"), verified.map((row) => row.statement), rows.length)) return false;

  rest = rest.replace(SPACE_IN_THOUSANDS, "$1");
  for (const match of rest.matchAll(NUMBER)) {
    const token = match[0];
    const before = rest.slice(Math.max(0, match.index - 80), match.index);
    const after = rest.slice(match.index + token.length);
    const currencyAfter = CURRENCY_AFTER.test(after);
    const marked = CURRENCY_BEFORE.test(before) || CODE_BEFORE.test(before) || currencyAfter;
    const magnitude = !currencyAfter && MAGNITUDE_AFTER.test(after);
    const otherCode = CODE_BEFORE.exec(before);
    if (OTHER_CURRENCY_BEFORE.test(before) || OTHER_CURRENCY_AFTER.test(after) || (otherCode && !otherCode[0].startsWith("EUR"))) return false;
    if (prices.has(token) && !magnitude) continue;
    if (marked) return false;
    if (/^\d+$/.test(token) && MODEL_NAME_BEFORE.test(before)) continue;
    if (dates.has(token) && !magnitude) continue;
    // "On the 3rd." is a day, not a count.
    const ordinal = ORDINAL_AFTER.exec(after);
    if (ordinal && isDayOfMonth(before, after.slice(ordinal[0].length))) {
      if (!days.some(([, , day]) => day === Number(token))) return false;
      continue;
    }
    const countable = ordinal || COUNT_NOUN_AFTER.test(after);
    if (/^\d+$/.test(token) && Number(token) <= rows.length && countable) continue;
    return false;
  }
  return true;
}

function textFor(texts, key, fallback) {
  return typeof key === "string" && Object.hasOwn(texts, key) ? texts[key] : fallback;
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
    const parts = outside.map((row) => `${shopLabel(row)} (${textFor(FILTER_TEXT, row.filterReason, "outside your limits")})`);
    sentences.push(`Confirmed offers outside your limits: ${parts.join(", ")}.`);
  }
  const unconfirmed = inGroup(3);
  if (unconfirmed.length > 0) {
    const parts = unconfirmed.map((row) => `${shopLabel(row)} (${textFor(REASON_TEXT, row.refused ? "refused" : row.reason, "the offer was not checked")})`);
    sentences.push(`Not confirmed: ${parts.join(", ")}.`);
  }
  const outOfStock = inGroup(4);
  if (outOfStock.length > 0) sentences.push(`Out of stock: ${outOfStock.map(shopLabel).join(", ")}.`);
  return sentences.join(" ");
}

/** Return true when a claim of status-claims.js does not agree with the rows. */
function isFalseClaim(claim, claims, rows, statusRows) {
  if (claim.shops === undefined) {
    const confirmed = rows.filter(isVerified).length;
    if (claim.kind === "out_of_stock") {
      const outOfStock = rows.filter((row) => row.state === "out_of_stock").length;
      if (claim.all) return outOfStock < rows.length;
      return claim.count === 0 ? outOfStock > 0 : claim.count > outOfStock;
    }
    if (claim.kind === "unconfirmed") {
      return claim.all ? confirmed > 0 && !claim.limited : claim.count > rows.length - confirmed && !claim.limited;
    }
    if (claim.all) return confirmed < rows.length;
    // A smaller number can be correct: "One shop is confirmed, and one more is over your maximum."
    return claim.count === 0 ? confirmed > 0 && !claim.limited : claim.count > confirmed;
  }
  // Two shops can have the same name. The claim is false only when it is false for each of them.
  return claim.shops.every((index) => {
    const row = statusRows[index];
    if (claim.kind === "unconfirmed") return isVerified(row) && !(claim.limited && row.group === 2);
    if (claim.kind === "out_of_stock") return !claim.reported && row.state !== "out_of_stock";
    if (isVerified(row) || (claim.answer && row.state === "out_of_stock")) return false;
    // "gave a signed offer, but it expired": the shop did send an offer, and it failed the check.
    if (claim.offer && row.state === "unconfirmed") return false;
    // "Corner Gadget says that it is confirmed, but it is not confirmed."
    const denied = claims.some((other) => other.kind === "unconfirmed" && other.shops?.includes(index));
    return !(claim.reported && denied);
  });
}

/** Return true when each claim about the state of a shop agrees with the rows. */
function hasOnlyTrueStates(text, rows, statusRows) {
  const shops = statusRows.map((row) => ({
    names: [typeof row.shopName === "string" ? row.shopName : "", row.shop, hostOf(row.shop)].map(clean),
  }));
  const plain = clean(text);
  // Read the text without its Markdown marks, and also with a space for each mark.
  return ["", " "].every((gap) => {
    const claims = statusClaims(plain.replace(MARKDOWN_MARKS, gap), shops);
    return !claims.some((claim) => isFalseClaim(claim, claims, rows, statusRows));
  });
}

/**
 * Check the explanation from the model against the ranked rows.
 *
 * Return { text, replaced: false } when each number in the text is a verified price,
 * a verified date, a count of shops or part of a name, and no words about the state of a shop
 * are against the rows. Otherwise return a summary
 * from the rows as { text: <summary>, replaced: true }. Text that is not a string is
 * also replaced. The function throws TypeError when rows is not an array.
 *
 * @param {string} text
 * @param {import("./compare.js").RankedRow[]} rows
 * @param {import("./compare.js").RankedRow[]} [statusRows] All rows of the table, when rows has
 *   only the shops that the assistant asked. A claim about a named shop is compared with these.
 * @returns {{ text: string, replaced: boolean }}
 */
export function guardExplanation(text, rows, statusRows = rows) {
  if (!Array.isArray(rows) || !rows.every((row) => row && typeof row === "object" && typeof row.shop === "string")) {
    throw new TypeError("guardExplanation: rows must be an array of ranked rows");
  }
  const summary = summarize(rows);
  // The summary is made from the rows. A shop name in it can look like a word of a claim.
  const isTrue = (value) => value === summary || hasOnlyTrueStates(value, rows, statusRows);
  if (typeof text === "string" && hasOnlyVerifiedNumbers(text, rows) && isTrue(text)) return { text, replaced: false };
  return { text: summary, replaced: true };
}
