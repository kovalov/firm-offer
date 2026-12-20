#!/usr/bin/env node
// Count the prices and delivery dates that no shop signed: how often a model named one, and
// how often the page showed one.
//
// Usage: node scripts/number-audit.mjs <runs.jsonl> [<runs.jsonl> ...]
//   Each line of a file is one run from tests/e2e/run-record.js. The script reads the saved
//   runs only. It opens no page and calls no model.
//
// The check does not use the code of the page that it judges (shared/explain-guard.js and
// shared/spelled-numbers.js). It finds the numbers in a text by itself, and it compares them
// with the statements that the recorder read from the shop servers and verified with the shop keys.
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
// - The script reads numbers and dates in words in English only. A relative date, such as
//   "tomorrow" or "in three days", is always unsigned, because an offer gives a calendar date.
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
const OTHER_CURRENCY = "(?:[$£₴¥₹₺₽₩]|(?:(?:us|canadian|australian|swiss|british|polish|czech)\\s+)?(?:usd|gbp|chf|uah|pln|czk|sek|nok|dkk|jpy|cad|aud|huf|ron|bgn|dollars?|bucks|pounds?|quid|hryvn[a-z]+|zlot[a-z]+|francs?|kron[a-z]+|korun[a-z]+|yen|yuan|rupees?|forints?|z[lł])(?![a-zął]))";
const AMOUNT = "(\\d{1,3}(?:[ ,.\\u00a0\\u202f]\\d{3})+(?:[.,]\\d{1,2})?|\\d+(?:[.,]\\d{1,2})?)(?!\\d)";
const START = "(?<![\\d.,])";
// "149k" and "149 thousand" are not the amount 149.
const MAGNITUDE = "(\\s*(?:k|m|thousand|hundred|million|grand(?!\\s+total)|cents?)(?![a-z]))?";
const UNIT = "(?!\\s*(?:minutes?|mins?|hours?|days?|weeks?|months?|years?|units?|pieces?|items?|%))";

// Numbers in words become digits first, so the rules for digits apply to them.
const WORD_VALUES = Object.fromEntries([
  ..."one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ").map((word, index) => [word, index + 1]),
  ..."twenty thirty forty fifty sixty seventy eighty ninety".split(" ").map((word, index) => [word, (index + 2) * 10]),
]);
const ORDINAL_VALUES = Object.fromEntries([
  ..."first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth thirteenth fourteenth fifteenth sixteenth seventeenth eighteenth nineteenth twentieth".split(" ").map((word, index) => [word, index + 1]),
  ["thirtieth", 30],
]);
const WORD = `(?:${[...Object.keys(WORD_VALUES), ...Object.keys(ORDINAL_VALUES)].join("|")}|hundred|thousand)(?![a-z])`;
const WORDS = new RegExp(`(?<![a-z\\d])(?:an?\\s+(?=hundred|thousand))?${WORD}(?:(?:[\\s-]+|\\s+and\\s+)${WORD})*`, "gi");
// A word for 1, 2 or 3 is mostly a count or a pronoun. It is a number only with one of these.
const NUMBER_AFTER = new RegExp(`^\\s*(?:euros?|eur|dollars?|cents?|percent|(?:(?:business|working|more)\\s+)?(?:days?|weeks?|hours?|minutes?)|(?:of\\s+)?${MONTH.replace("(", "(?:")})(?![a-z])`, "i");
const NUMBER_BEFORE = new RegExp(`(?:costs?|(?:on|by|until)\\s+the|${MONTH.replace("(", "(?:")}(?:\\s+the)?)\\s+$`, "i");

// The verb in "one may be cheaper" is not a month. "3 May", "third of may" and "on 3 may" are.
const IS_VERB = (month, match, before) => /^(?:may|march)/.test(month) && !/\sof\s/i.test(match) && !/\b(?:on|by|until)\s+(?:the\s+)?$/i.test(before);

const SMALL_WORD = `(?:${[...Object.keys(WORD_VALUES).filter((word) => WORD_VALUES[word] < 20), ...Object.keys(ORDINAL_VALUES)].join("|")})`;
const SEPARATE_WORDS = new RegExp(`^${SMALL_WORD}(?:[\\s-]+(?:and\\s+)?${SMALL_WORD})+$`, "i");
// "December. One is" and "December two shops" are no dates.
const NO_DAY = (before, after) => (/[a-z]{4}\.\s+$/i.test(before) && !/\bsept\.\s+$/i.test(before)) || (/[a-z]{3}\.?\s+$/i.test(before) && /^\s+(?:shops?|stores?|sellers?|offers?)\b/i.test(after));

function wordsToDigits(text) {
  return text.replace(WORDS, (match, offset) => {
    // "149 thousand" keeps its word: it is a magnitude.
    if (/^(?:hundred|thousand)/i.test(match) && /\d[\s-]*$/.test(text.slice(0, offset))) return match;
    // "The third one" and "three one" are two numbers, so they stay words.
    if (SEPARATE_WORDS.test(match)) return match;
    let total = 0;
    let part = 0;
    let ordinal = false;
    for (const word of match.toLowerCase().split(/[\s-]+/)) {
      if (word === "hundred") part = (part || 1) * 100;
      else if (word === "thousand") {
        total += (part || 1) * 1000;
        part = 0;
      } else if (ORDINAL_VALUES[word]) {
        part += ORDINAL_VALUES[word];
        ordinal = true;
      } else part += WORD_VALUES[word] ?? 0;
    }
    const value = total + part;
    const before = text.slice(0, offset);
    const after = text.slice(offset + match.length);
    const verb = IS_VERB(after.trimStart(), "", before);
    if (value <= 3 && (verb || !NUMBER_AFTER.test(after)) && (!NUMBER_BEFORE.test(before) || NO_DAY(before, after))) return match;
    return `${value}${ordinal ? "th" : ""}`;
  });
}

const TIME_UNIT = "(?:(?:business|working|more|full)\\s+)?(?:days?|weeks?|fortnight|months?|hours?)(?![a-z])";
// Up to 10 words in one part of a sentence.
const SOME_WORDS = "(?:[,:]?\\s+(?!(?:and|but|or)\\b)[^\\s.,:;!?]+){0,10}[,:]?";
const NOT_CHECKED = "(?<!(?:confirmed|checked|signed|verified|answered)\\s+)";
const RELATIVE_DATES = new RegExp([
  "(?:the\\s+day\\s+after\\s+)?tomorrow",
  "overnight",
  "(?:next|this|on|by|coming)\\s+(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day|the\\s+weekend|weekend|christmas)",
  "(?:mon|tues|wednes|thurs|fri|satur|sun)day",
  "on\\s+(?:mon|tue|tues|wed|thu|thurs|fri|sat|sun)",
  "new\\s+year",
  "(?:next|same|this)[\\s-]+(?:business\\s+)?(?:day|week|month)",
  "(?:end|start|beginning|middle)\\s+of\\s+(?:the|this|next)\\s+(?:week|month|year)",
  `(?:in|within|after)\\s+(?:under\\s+)?(?:\\d+|an?|a\\s+few|few|several|a\\s+couple\\s+of|the(?!\\s+day)|the\\s+next\\s+few|the\\s+next\\s+\\d+)\\s+${TIME_UNIT}`,
  "(?:in|within)\\s+days",
  "(?:a\\s+couple\\s+of|a\\s+few|several)\\s+(?:days|weeks)",
  "weekend",
  "(?:about\\s+an?|an?)\\s+(?:day|week|month)(?:\\s+from\\s+now)?",
  "fortnight",
  `(?:deliver|arriv|ship)[a-z]*${SOME_WORDS}\\s+${NOT_CHECKED}(?:today|tonight)`,
  `(?:gets?|receives?|expect|comes?|have\\s+(?:it|them))(?!(?:\\s+(?!today|tonight)[a-z]+){0,3}\\s+(?:offer|answer))${SOME_WORDS}\\s+${NOT_CHECKED}(?:today|tonight)`,
  "(?:today|tonight)(?:\\s+(?!and\\b|but\\b)[^\\s.,;!?]+){0,3}\\s+(?:deliver|arriv|ship)[a-z]*",
].map((part) => `\\b(?:${part})(?![a-z])`).join("|"), "gi");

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
 *   gives no year, "---DD" for a day only and "--MM" for a month only. A date with two readings holds both, with "|" between them. A relative date
 *   is its own text, such as "tomorrow". other holds the remaining numbers as text.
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
  rest = wordsToDigits(rest.replace(/[\u2010-\u2015]/g, "-"));
  take(/\boffer\b\s*:\s*([A-Z0-9]{4}-?[A-Z0-9]{4})(?![A-Z0-9])/gi, ([, code]) => (normalizeRef(code) ? undefined : false));

  take(RELATIVE_DATES, ([match]) => {
    dates.push(match.toLowerCase());
  });
  // Dates with a year or a month name.
  take(/(?<!\d)(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/g, ([, y, m, d]) => date(y, m, d));
  take(/(?<!\d)(\d{1,2})([./-])(\d{1,2})\2(\d{4}|\d{2})(?!\d)/g, ([, a, , b, y]) => dayAndMonth(y, a, b));
  take(new RegExp(`${START}(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH}(?:,?\\s+(\\d{4})(?!\\d))?`, "gi"), ([match, d, month, y, offset]) => !IS_VERB(month, match, rest.slice(0, offset)) && named(y, month, d));
  take(new RegExp(`(?<![a-z])${MONTH}\\s+(?:the\\s+)?(\\d{1,2})(?:st|nd|rd|th)?(?!\\d)(?:,?\\s+(\\d{4})(?!\\d))?`, "gi"), ([, month, d, y]) => named(y, month, d));

  // "in January" and "December delivery" give a month only. "May" and "march" can be verbs.
  take(new RegExp(`(?<![a-z])(?:(?:in|by|until|before|after|early|late|mid)[\\s-]+${MONTH}|(january|february|april|june|july|august|september|october|november|december)(?![a-z]))`, "gi"), ([, near, full]) => {
    dates.push(`--${pad(MONTHS.indexOf((near ?? full).slice(0, 3).toLowerCase()) + 1)}`);
  });
  // "on the 24th." gives a day without a month. "On the 2nd try" does not.
  take(/(?<![a-z])(?:on|by|until)\s+the\s+(\d{1,2})(?:st|nd|rd|th)(?=\s*(?:$|[.,;:!?)]))/gi, ([match, day, offset]) => {
    // "Followed by the second." is no date. "Arrives by the second." is one.
    if (/^by/i.test(match) && /(?:followed|signed|given|made|checked)\s+$/i.test(rest.slice(Math.max(0, offset - 20), offset))) return false;
    dates.push(`---${pad(day)}`);
  });

  // Amounts with a currency.
  take(new RegExp(`${START}(\\d+)\\s*euros?\\s+(?:and\\s+)?(\\d{1,2})\\s+cents?(?![a-z])`, "gi"), ([, whole, cents]) => {
    prices.push(Number(whole) * 100 + Number(cents));
  });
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
  const dates = new Set([...days, ...days.map((day) => `-${day.slice(4)}`), ...days.map((day) => `--${day.slice(7)}`), ...days.map((day) => `-${day.slice(4, 7)}`)]);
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
