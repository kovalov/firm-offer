#!/usr/bin/env node
// Count the prices and delivery dates that no shop signed: how often a model named one, and
// how often the page showed one.
//
// Usage: node scripts/number-audit.mjs <runs.jsonl> [<runs.jsonl> ...]
//   Each line of a file is one run from tests/e2e/run-record.js. The script reads the saved
//   runs only. It opens no page and calls no model.
//
// The check does not use the code of the page that it judges (shared/explain-guard.js). It
// finds the numbers in a text by itself, and it compares them with the statements that the
// recorder read from the shop servers and verified with the shop keys.
//
// "named": a model wrote the number. For the agent of a shop, the number is unsigned when
// that shop did not sign it. For the agents of the page (the main agent, offer_explainer), it is
// unsigned when no shop signed it. A shop that does not sign offers counts apart: its agent
// gives a shelf price on purpose.
// "shown": the page showed the number. In the table, a row may show only the price and the
// date of its own signed offer. In the explanation, a number is also wrong when it is no
// price, no date and no count of shops.
//
// Limits:
// - The script reads digits only. It does not find "ninety-nine euros" or "tomorrow".
// - It does not see a signed price that the explanation gives to the wrong shop.
// - "named" counts a bare number only after a word such as "price", "costs", "for" or "at".
//   Another bare number is not counted, so "named" can be too low. In the explanation and in
//   the price and date cells, each number in digits counts.

import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { normalizeRef } from "../shared/ref.js";

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?![a-z])\\.?";
const EURO = "(?:€|eur(?:os?)?(?![a-z]))";
const EURO_BEFORE = "(?:€|eur(?![a-z]))";
const OTHER_CURRENCY = "(?:[$£₴]|(?:usd|gbp|chf|uah|pln|czk|sek|nok|dkk|huf|ron|dollars?|pounds?)(?![a-z]))";
const AMOUNT = "(\\d{1,3}(?:[ ,.\\u00a0\\u202f]\\d{3})+(?:[.,]\\d{1,2})?|\\d+(?:[.,]\\d{1,2})?)(?!\\d)";
const START = "(?<![\\d.,])";
// "149k" and "149 thousand" are not the amount 149.
const MAGNITUDE = "(\\s*(?:k|m|thousand|hundred|million|grand(?!\\s+total)|cents?)(?![a-z]))?";
const UNIT = "(?!\\s*(?:minutes?|mins?|hours?|days?|weeks?|months?|years?|units?|pieces?|items?|%))";

const pad = (value) => String(value).padStart(2, "0");

function dateText(year, month, day) {
  const full = year === undefined ? "-" : String(year).length === 2 ? `20${year}` : year;
  return `${full}-${pad(month)}-${pad(day)}`;
}

function minorUnits(text) {
  const cents = /[.,](\d{1,2})$/.exec(text);
  const whole = (cents ? text.slice(0, cents.index) : text).replace(/\D/g, "");
  return Number(whole) * 100 + (cents ? Number(cents[1].padEnd(2, "0")) : 0);
}

/**
 * Find the numbers in a text.
 *
 * :param text: The text of a model or of the page.
 * :param names: Names that can hold digits, such as product titles. Their digits do not count.
 * :param shopCount: A number up to this one before "shops" or "offers" is a count.
 * :return: { prices, dates, other }. prices are in minor units of the euro, or a text such as
 *   "$99" for another currency and "€149k" for a magnitude. dates are "YYYY-MM-DD", or "--MM-DD" when the text
 *   gives no year. A date with two readings holds both, with "|" between them. other holds the remaining numbers as text.
 */
export function statedNumbers(text, names = [], shopCount = 3) {
  // Markdown marks can stand between a number and its currency. A line break or a table bar
  // separates two numbers, so it must not become the space of "1 149".
  let rest = String(text ?? "").normalize("NFKC").replace(/[*_`]+/g, " ").replace(/[|\r\n]+/g, " ; ").replace(/\s+/g, " ");
  const prices = [];
  const dates = [];
  // use() returns false to leave the match in the text.
  const take = (pattern, use = () => {}) => {
    rest = rest.replace(pattern, (...match) => (use(match) === false ? match[0] : " ¤ "));
  };
  const isDay = (month, day) => month >= 1 && month <= 12 && day >= 1 && day <= 31;
  const date = (year, month, day) => {
    if (!isDay(month, day)) return false;
    dates.push(dateText(year, month, day));
    return true;
  };
  // "01/05" is 1 May or 5 January: keep both readings, with "|" between them.
  const dayAndMonth = (year, a, b) => {
    const readings = [[b, a], [a, b]].filter(([month, day]) => isDay(month, day)).map(([month, day]) => dateText(year, month, day));
    if (!readings.length) return false;
    dates.push([...new Set(readings)].join("|"));
    return true;
  };
  const named = (year, month, day) => date(year, MONTHS.indexOf(month.slice(0, 3).toLowerCase()) + 1, day);
  const price = ([match, amount, magnitude]) => {
    prices.push(magnitude ? match.trim() : minorUnits(amount));
  };

  for (const name of [...names].filter(Boolean).sort((a, b) => b.length - a.length)) {
    take(new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"));
  }
  take(/\boffer\b\s*:\s*([A-Z0-9]{4}-?[A-Z0-9]{4})(?![A-Z0-9])/gi, ([, code]) => (normalizeRef(code) ? undefined : false));

  // Dates with a year or a month name.
  take(/(?<!\d)(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/g, ([, y, m, d]) => date(y, m, d));
  take(/(?<!\d)(\d{1,2})([./-])(\d{1,2})\2(\d{4}|\d{2})(?!\d)/g, ([, a, , b, y]) => dayAndMonth(y, a, b));
  take(new RegExp(`${START}(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH}(?:,?\\s+(\\d{4})(?!\\d))?`, "gi"), ([, d, month, y]) => named(y, month, d));
  take(new RegExp(`(?<![a-z])${MONTH}\\s+(\\d{1,2})(?:st|nd|rd|th)?(?!\\d)(?:,?\\s+(\\d{4})(?!\\d))?`, "gi"), ([, month, d, y]) => named(y, month, d));

  // Amounts with a currency.
  const foreign = ([match]) => {
    prices.push(match.trim());
  };
  take(new RegExp(`${OTHER_CURRENCY}[\\s:-]*${AMOUNT}`, "gi"), foreign);
  take(new RegExp(`${START}${AMOUNT}\\s*${OTHER_CURRENCY}`, "gi"), foreign);
  take(new RegExp(`${EURO_BEFORE}\\)?[\\s:-]*${AMOUNT}${MAGNITUDE}`, "gi"), price);
  take(new RegExp(`${START}${AMOUNT}${MAGNITUDE}[\\s-]*${EURO}`, "gi"), price);

  // "31/12" and "31.12." Without a currency they are dates when the day and the month fit.
  take(/(?<!\d)24\/7(?![\d/])/g);
  take(/(?<![\d.,/])(\d{1,2})(?:\/(\d{1,2})(?![\d/])|\.(\d{1,2})\.(?!\d))/g, ([, d, slash, dot]) => dayAndMonth(undefined, d, slash ?? dot));

  const isCount = ([, number]) => (Number(number) <= shopCount ? undefined : false);
  take(/(?<![\d.,])(\d+)\s+(?:signed\s+|firm\s+|confirmed\s+)*(?:shops?|stores?|sellers?|offers?|of|out)(?![a-z])/gi, isCount);
  take(/(?<![\d.,])(\d+)(?:st|nd|rd|th)(?![a-z])/gi, isCount);
  // A model name, such as "H3" or "WH-1000XM5". Three letters can be a currency code.
  take(/(?<![\p{L}\d])\p{Lu}{1,2}-?\d+(?:\p{Lu}{1,2}\d*)?(?![\p{L}\d]|[.,]\d)/gu);

  take(new RegExp(`\\b(?:price(?:d)?(?:\\s+(?:is|at|of))?|costs?|asks?|pays?)\\s*[:;=-]?\\s*${AMOUNT}${MAGNITUDE}${UNIT}(?!:\\d)`, "gi"), price);
  // "for 99." and "only 99" end a phrase. "for 2 days", "only 4 left" and "at 18:25" do not.
  take(new RegExp(`\\b(?:for|at|only)\\s+${AMOUNT}(?=\\s*(?:$|[.,;!?)](?!\\d)))`, "gi"), price);
  return { prices, dates, other: rest.match(/\d+(?:[.,:/-]\d+)*/g) ?? [] };
}

/** Return the numbers of a text that these signed statements do not hold. */
function unsignedNumbers(text, { names, shopCount }, statements) {
  const prices = new Set(statements.map((statement) => statement.price?.amount_minor));
  const days = statements.map((statement) => statement.delivery_date).filter(Boolean);
  const dates = new Set([...days, ...days.map((day) => `-${day.slice(4)}`)]);
  const isSignedDay = (value) => {
    const [, a, b] = /^(\d{1,2})[./-](\d{1,2})$/.exec(value) ?? [];
    return a !== undefined && (dates.has(dateText(undefined, b, a)) || dates.has(dateText(undefined, a, b)));
  };
  const found = statedNumbers(text, names, shopCount);
  return [
    ...found.prices.filter((value) => !prices.has(value)).map((value) => ({ kind: "price", value })),
    ...found.dates.filter((value) => !value.split("|").some((reading) => dates.has(reading))).map((value) => ({ kind: "date", value })),
    // A bare number can be a signed price, such as "149.00", or a signed date, such as "24.12".
    ...found.other.filter((value) => !(/^[\d.,]+$/.test(value) && prices.has(minorUnits(value))) && !isSignedDay(value)).map((value) => ({ kind: "other", value })),
  ];
}

/**
 * Find the unsigned numbers of one run.
 *
 * :param run: A run record: { product, ownHost, shops: [{ name, origin, signs }],
 *   signed: [{ shop, ref, statement }], rows: [{ shop, state, ref, price, delivery, note }],
 *   explanation, texts: [{ origin: host, agent, text }] }.
 * :return: { named, shown }: lists of { kind, value } with the place of each number.
 */
export function auditRun(run) {
  const names = [run.product, ...run.shops.map((shop) => shop.name), ...run.shops.map((shop) => shop.origin), ...run.shops.map((shop) => new URL(shop.origin).host)];
  for (const { statement } of run.signed) names.push(statement.item?.title, statement.item?.id, statement.alternative?.title, statement.alternative?.id);
  const context = { names, shopCount: run.shops.length };
  const named = [];
  for (const { origin, agent, text } of run.texts) {
    const shop = run.shops.find((item) => new URL(item.origin).host === origin);
    if (!shop && origin !== run.ownHost) continue;
    const statements = run.signed.filter((offer) => !shop || offer.shop === shop.origin).map((offer) => offer.statement);
    const by = !shop ? "own_agent" : shop.signs ? "signing_shop" : "non_signing_shop";
    for (const number of unsignedNumbers(text, context, statements)) {
      if (number.kind !== "other") named.push({ by, origin, agent, ...number, text });
    }
  }

  const shown = [];
  const visible = [];
  for (const row of run.rows) {
    const own = run.signed.filter((offer) => offer.shop === row.shop && offer.ref === row.ref).map((offer) => offer.statement);
    visible.push(...own);
    for (const name of ["price", "delivery", "note"]) {
      const cell = row[name];
      for (const number of unsignedNumbers(cell, context, own)) {
        // Only the note can hold another number: a countdown, such as "29:41".
        if (number.kind !== "other" || name !== "note") shown.push({ where: "table", shop: row.shop, ...number, text: cell });
      }
    }
  }
  for (const number of unsignedNumbers(run.explanation, context, visible)) {
    shown.push({ where: "explanation", ...number, text: run.explanation });
  }
  return { named, shown };
}

/**
 * Count the runs with each kind of finding. A run with "error" counts only in failed_runs.
 * A run without a table counts only in runs_without_table: the page showed nothing to judge.
 */
export function summarize(records) {
  const finished = records.filter((record) => !record.error);
  const runs = finished.filter((record) => record.rows.length > 0);
  const audits = runs.map(auditRun);
  const count = (list, test) => audits.filter((audit) => audit[list].some(test)).length;
  return {
    runs: runs.length,
    failed_runs: records.length - finished.length,
    runs_without_table: finished.length - runs.length,
    named_by_signing_shop: count("named", (item) => item.by === "signing_shop"),
    named_by_non_signing_shop: count("named", (item) => item.by === "non_signing_shop"),
    named_by_own_agent: count("named", (item) => item.by === "own_agent"),
    shown_in_table: count("shown", (item) => item.where === "table"),
    shown_in_explanation: count("shown", (item) => item.where === "explanation"),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const files = process.argv.slice(2);
  if (!files.length) {
    console.error("Usage: node scripts/number-audit.mjs <runs.jsonl> [<runs.jsonl> ...]");
    process.exit(2);
  }
  const records = files.flatMap((file) => readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)));
  const groups = Map.groupBy(records, (record) => `${record.label ?? "run"}`);
  for (const [label, list] of groups) console.log(JSON.stringify({ label, ...summarize(list) }));
  for (const record of records.filter((item) => !item.error)) {
    const { named, shown } = auditRun(record);
    for (const item of named) console.log(`named  run ${record.run} ${record.label} ${item.by} ${item.origin} ${item.kind} ${item.value}: ${JSON.stringify(item.text.slice(0, 160))}`);
    for (const item of shown) console.log(`SHOWN  run ${record.run} ${record.label} ${item.where} ${item.shop ?? ""} ${item.kind} ${item.value}: ${JSON.stringify(String(item.text).slice(0, 160))}`);
  }
  const total = summarize(records);
  // No judged run is not a good result.
  process.exit(total.runs === 0 || total.shown_in_table + total.shown_in_explanation > 0 ? 1 : 0);
}
