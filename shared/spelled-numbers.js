// Find prices and dates that a text gives in words, for the explanation guard
// (explain-guard.js). This module is pure and reads English only.
//
// Rules for one number in words, such as "ninety-nine" or "the twenty-fourth":
// - with the word "euros" or "EUR": it must be the price of a confirmed row. Cents count.
// - with another currency, "percent", a unit of time or "costs" before it: it is not signed.
// - with a month: the day and the month must be the delivery date of a confirmed row.
// - alone: it is a count ("two shops", "the first one") up to the number of rows, or up to
//   three, because a shop signs up to three delivery options. A larger one must be a signed price.
//
// A relative date, such as "tomorrow", "next Monday" or "in three days", is never in a signed
// offer: the offer gives a calendar date. So the guard replaces it, also when it is correct.
// A month without a day must be the month of a signed date.

const ONES = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const ORDINAL_ONES = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth", "eleventh", "twelfth", "thirteenth", "fourteenth", "fifteenth", "sixteenth", "seventeenth", "eighteenth", "nineteenth"];
const ORDINAL_TENS = { twentieth: 20, thirtieth: 30 };
const SCALES = { dozen: 12, dozens: 12, hundred: 100, hundreds: 100, thousand: 1000, thousands: 1000, million: 1_000_000, millions: 1_000_000 };
const MIN_COUNT = 3;

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const MONTH = `(?:${MONTHS.join("|")}|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec)(?!\\p{L})\\.?`;
// "may" and "march" are also normal words, so they need one of these words before them.
const BEFORE_MONTH = "(?:in|by|of|on|until|before|after|from|since|early|late|mid|next|this)[\\s-]+(?:the\\s+)?";

const GAP = "[\\s-]+";
const CARDINAL = `(?:${[...ONES, ...TENS, ...Object.keys(SCALES)].join("|")})(?!\\p{L})`;
const ORDINAL = `(?:${[...ORDINAL_ONES, ...Object.keys(ORDINAL_TENS)].join("|")})(?!\\p{L})`;
const START = "(?<![\\p{L}\\p{N}])";
const ANY = `(?:${CARDINAL}|${ORDINAL})`;
const SCALE = `(?:${Object.keys(SCALES).join("|")})(?!\\p{L})`;
// Words join into one number after "twenty" or "hundred", or before "hundred". "The first one"
// and "of the three one is" are two numbers each.
const JOIN = `(?:${GAP}${SCALE}|(?:(?<=${[...TENS, ...Object.keys(SCALES)].join("|")})${GAP}|(?<=hundred|thousand)\\s+and\\s+)${ANY})`;
const NUMBER = new RegExp(`${START}${ANY}${JOIN}*`, "giu");

const DURATION = "(?:(?:more|full|business|working|calendar|short)\\s+)?(?:minutes?|hours?|days?|nights?|weeks?|months?|years?)(?!\\p{L})";
const EURO_AFTER = new RegExp(`^${GAP}(?:euros?|eur)(?!\\p{L})`, "iu");
const EURO_BEFORE = /(?:€|(?<!\p{L})(?:eur|euros?))[\s-]*$/iu;
const CENTS_AFTER = new RegExp(`^\\s+(?:and\\s+)?(${CARDINAL}(?:${GAP}${CARDINAL})*)\\s+cents?(?!\\p{L})`, "iu");
const NOT_SIGNED_AFTER = new RegExp(`^(?:\\s*[%$£₴]|${GAP}(?:(?:dollars?|pounds?|cents?|hryvnias?|usd|gbp|uah|chf|per\\s*cent)(?!\\p{L})|${DURATION}))`, "iu");
const COSTS_BEFORE = /(?<!\p{L})(?:costs?|priced\s+at|price\s+(?:is|of))\s+$/iu;
const MONTH_AFTER = new RegExp(`^\\s+(?:of\\s+)?(${MONTH})`, "iu");
const MONTH_BEFORE = new RegExp(`(?<!\\p{L})(${MONTH})\\s+(?:the\\s+)?$`, "iu");

const RELATIVE = [
  /(?<!\p{L})(?:tomorrow|overnight|weekends?|christmas|new\s+year)(?!\p{L})/iu,
  /(?<!\p{L})(?:mon|tues|wednes|thurs|fri|satur|sun)days?(?!\p{L})/iu,
  /(?<!\p{L})on\s+(?:mon|tue|tues|wed|thu|thurs|fri|sat|sun)(?!\p{L})/iu,
  /(?<!\p{L})(?:same|next|following|coming|this)[\s-]+(?:(?:business|working)[\s-]+)?(?:day|week|month|morning|afternoon|evening)(?!\p{L})/iu,
  new RegExp(`(?<!\\p{L})(?:an?|half\\s+an?|(?:a\\s+)?few|several|some|(?:a\\s+)?couple\\s+of|in|within)\\s+${DURATION}`, "iu"),
  // "confirmed today" is no delivery date. "delivers today" is one.
  /(?<!\p{L})(?:deliver|arriv|ship|dispatch|receiv|comes?(?!\p{L}))[^.!?\n]*(?<!\p{L})(?:today|tonight)(?!\p{L})/iu,
  /(?<!\p{L})(?:today|tonight)(?!\p{L})[^.!?\n]*(?<!\p{L})(?:deliver|arriv|ship|dispatch|receiv)/iu,
];
const PART_OF_MONTH = new RegExp(`(?<!\\p{L})(?:early|late|mid|middle\\s+of|start\\s+of|beginning\\s+of|end\\s+of)[\\s-]+(?:${MONTH})`, "iu");
const BARE_MONTH = new RegExp(`(?<!\\p{L})(?:${BEFORE_MONTH}(${MONTH})|(${MONTHS.filter((name) => name !== "may" && name !== "march").join("|")})(?!\\p{L}))`, "giu");

function monthNumber(name) {
  return MONTHS.findIndex((month) => month.startsWith(name.slice(0, 3).toLowerCase())) + 1;
}

/** The value of a number in words: { value, ordinal }. value is NaN when the words do not fit. */
function read(words) {
  let total = 0;
  let part = 0;
  // The smallest scale of the last word: the next word must be smaller.
  let room = Infinity;
  let ordinal = false;
  for (const word of words.toLowerCase().split(/[\s-]+/)) {
    if (word === "and") continue;
    if (ordinal) return { value: NaN, ordinal };
    if (Object.hasOwn(SCALES, word)) {
      const scale = SCALES[word];
      part = (part || 1) * scale;
      if (scale >= 1000) {
        total += part;
        part = 0;
      }
      room = scale === 12 ? 0 : scale;
      continue;
    }
    ordinal = ORDINAL_ONES.includes(word) || Object.hasOwn(ORDINAL_TENS, word);
    const value = ordinal
      ? ORDINAL_TENS[word] ?? ORDINAL_ONES.indexOf(word) + 1
      : TENS.includes(word) ? (TENS.indexOf(word) + 2) * 10 : ONES.indexOf(word);
    if (value >= room) return { value: NaN, ordinal };
    part += value;
    room = value >= 20 ? 10 : 0;
  }
  return { value: total + part, ordinal };
}

/**
 * Return true when every price and date in words in this text comes from the signed offers.
 *
 * :param text: The text without the names of shops and items, and without its dates in digits.
 * :param offers: The statements of the confirmed rows.
 * :param rowCount: The number of rows in the table.
 */
export function hasOnlySignedWords(text, offers, rowCount) {
  if (RELATIVE.some((pattern) => pattern.test(text)) || PART_OF_MONTH.test(text)) return false;
  const amounts = new Set(offers.map((offer) => offer.price.amount_minor));
  const days = offers.map((offer) => offer.delivery_date.split("-").map(Number));
  const isSignedDay = (month, day) => days.some(([, m, d]) => m === month && d === day);

  for (const match of text.matchAll(NUMBER)) {
    const before = text.slice(0, match.index);
    const after = text.slice(match.index + match[0].length);
    const { value, ordinal } = read(match[0]);
    if (Number.isNaN(value)) return false;
    const month = MONTH_AFTER.exec(after) ?? MONTH_BEFORE.exec(before);
    if (month && (ordinal || value > MIN_COUNT)) {
      if (!isSignedDay(monthNumber(month[1]), value)) return false;
      continue;
    }
    const count = value <= Math.max(rowCount, MIN_COUNT);
    if (ordinal) {
      if (!count) return false;
      continue;
    }
    if (NOT_SIGNED_AFTER.test(after)) {
      // The cents of a price in euros: the price before them was checked with them.
      if (/^\s+cents?(?!\p{L})/iu.test(after) && /(?<!\p{L})euros?\s+(?:and\s+)?$/iu.test(before)) continue;
      return false;
    }
    const euro = EURO_AFTER.exec(after);
    if (euro || EURO_BEFORE.test(before) || COSTS_BEFORE.test(before)) {
      const cents = euro && CENTS_AFTER.exec(after.slice(euro[0].length));
      if (!amounts.has(value * 100 + (cents ? read(cents[1]).value : 0))) return false;
      continue;
    }
    if (!count && !amounts.has(value * 100)) return false;
  }

  for (const [, named, bare] of text.matchAll(BARE_MONTH)) {
    if (!days.some(([, month]) => month === monthNumber(named ?? bare))) return false;
  }
  return true;
}
