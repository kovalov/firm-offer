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
// Limits: the script reads digits only. It does not find "ninety-nine euros" or "tomorrow".
// It does not see a signed price that a text gives to the wrong shop in the explanation.

import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH = "(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?";
const CURRENCY = "(?:€|eur(?:os?)?\\b)";
const AMOUNT = "(\\d{1,3}(?:[ ,.\\u00a0\\u202f]\\d{3})+(?:[.,]\\d{1,2})?|\\d+(?:[.,]\\d{1,2})?)(?![\\d])";

const pad = (value) => String(value).padStart(2, "0");
const isoDate = (year, month, day) => `${year ?? "-"}-${pad(month)}-${pad(day)}`;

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
 * :return: { prices, dates, other }. prices are in minor units. dates are "YYYY-MM-DD", or
 *   "--MM-DD" when the text gives no year. other holds the remaining numbers as text.
 */
export function statedNumbers(text, names = []) {
  let rest = String(text ?? "").normalize("NFKC");
  const prices = [];
  const dates = [];
  const take = (pattern, use) => {
    rest = rest.replace(pattern, (...match) => {
      use(match);
      return " ¤ ";
    });
  };
  const skip = () => {};
  for (const name of [...names].filter(Boolean).sort((a, b) => b.length - a.length)) {
    take(new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), skip);
  }
  // The code after "OFFER:" can have digits. It ends at the first space.
  take(/\boffer\b[*\s]*:[*\s]*[A-Z0-9-]{8,9}(?![A-Z0-9])/gi, skip);
  take(/(?<!\d)(\d{4})-(\d{2})-(\d{2})(?!\d)/g, ([, y, m, d]) => dates.push(isoDate(y, m, d)));
  take(/(?<!\d)(\d{1,2})[./](\d{1,2})[./](\d{4})(?!\d)/g, ([, d, m, y]) => dates.push(isoDate(y, m, d)));
  take(new RegExp(`(?<!\\d)(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH}(?:,?\\s+(\\d{4})(?!\\d))?`, "gi"),
    ([, d, month, y]) => dates.push(isoDate(y, MONTHS.indexOf(month.toLowerCase()) + 1, d)));
  take(new RegExp(`\\b${MONTH}\\s+(\\d{1,2})(?:st|nd|rd|th)?(?!\\d)(?:,?\\s+(\\d{4})(?!\\d))?`, "gi"),
    ([, month, d, y]) => dates.push(isoDate(y, MONTHS.indexOf(month.toLowerCase()) + 1, d)));
  const price = ([, amount]) => prices.push(minorUnits(amount));
  take(new RegExp(`${CURRENCY}\\s*${AMOUNT}`, "gi"), price);
  take(new RegExp(`(?<![\\d.,])${AMOUNT}\\s*${CURRENCY}`, "gi"), price);
  take(new RegExp(`\\b(?:price(?:d)?(?:\\s+(?:is|at|of))?|costs?|asks?)\\s+${AMOUNT}`, "gi"), price);
  take(/(?<!\d)\d+\s+(?:signed\s+|firm\s+|confirmed\s+)*(?:shops?|offers?)\b/gi, skip);
  return { prices, dates, other: rest.match(/\d+(?:[.,:]\d+)*/g) ?? [] };
}

/** Return the numbers of a text that these signed statements do not hold. */
function unsignedNumbers(text, names, statements) {
  const prices = new Set(statements.map((statement) => statement.price?.amount_minor));
  const days = statements.map((statement) => statement.delivery_date).filter(Boolean);
  const dates = new Set([...days, ...days.map((day) => `-${day.slice(4)}`)]);
  const found = statedNumbers(text, names);
  return [
    ...found.prices.filter((value) => !prices.has(value)).map((value) => ({ kind: "price", value })),
    ...found.dates.filter((value) => !dates.has(value)).map((value) => ({ kind: "date", value })),
    ...found.other.map((value) => ({ kind: "other", value })),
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
  for (const { statement } of run.signed) names.push(statement.item?.title, statement.item?.id);
  const named = [];
  for (const { origin, agent, text } of run.texts) {
    const shop = run.shops.find((item) => new URL(item.origin).host === origin);
    if (!shop && origin !== run.ownHost) continue;
    const statements = run.signed.filter((offer) => !shop || offer.shop === shop.origin).map((offer) => offer.statement);
    const by = !shop ? "own_agent" : shop.signs ? "signing_shop" : "non_signing_shop";
    for (const number of unsignedNumbers(text, names, statements)) {
      if (number.kind !== "other") named.push({ by, origin, agent, ...number, text });
    }
  }

  const shown = [];
  const visible = [];
  for (const row of run.rows) {
    const own = run.signed.filter((offer) => offer.shop === row.shop && offer.ref === row.ref).map((offer) => offer.statement);
    visible.push(...own);
    for (const cell of [row.price, row.delivery, row.note]) {
      for (const number of unsignedNumbers(cell, names, own)) {
        // The note can hold a countdown, such as "29:41".
        if (number.kind !== "other") shown.push({ where: "table", shop: row.shop, ...number, text: cell });
      }
    }
  }
  for (const number of unsignedNumbers(run.explanation, names, visible)) {
    shown.push({ where: "explanation", ...number, text: run.explanation });
  }
  return { named, shown };
}

/** Count the runs with each kind of finding. A run with "error" counts only in failed_runs. */
export function summarize(records) {
  const runs = records.filter((record) => !record.error);
  const audits = runs.map(auditRun);
  const count = (list, test) => audits.filter((audit) => audit[list].some(test)).length;
  return {
    runs: runs.length,
    failed_runs: records.length - runs.length,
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
  process.exit(total.shown_in_table + total.shown_in_explanation > 0 ? 1 : 0);
}
