// Find prices and dates that a text gives in words, for the explanation guard
// (explain-guard.js). This module is pure and reads English only.
//
// Rules for one number in words, such as "ninety-nine" or "the twenty-fourth":
// - with the word "euros" or "EUR": it must be the price of a confirmed row. Cents count.
// - with another currency, "percent", "grand" or a unit of time: it is not signed.
// - with a month: the day and the month must be the delivery date of a confirmed row.
// - as a day without a month ("on the third."): a signed date must have that day.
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
// "this" is not one of them: "this may be because" is usual text.
const BEFORE_MONTH = "(?:in|by|of|on|until|before|after|from|since|early|late|mid)[\\s-]+(?:the\\s+)?";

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

// Every signed price is in euros, so an amount in another currency is not signed.
const OTHER_CURRENCY = "(?:(?!€)\\p{Sc}|(?<!\\p{L})(?:(?:us|american|canadian|australian|british|swiss|polish|czech|swedish|norwegian|danish|japanese|ukrainian)[\\s-]+)?(?:dollars?|bucks|pounds?|quid|hryvn(?:ia|ias|i|ya|yas)|zlot(?:y|ys|ies)|z[lł]|francs?|krona|kronor|krone|kroner|korunas?|kč|yen|yuan|rupees?|lira|liras|lei|forints?|usd|gbp|uah|chf|pln|czk|sek|nok|dkk|jpy|cny|inr|ron|huf|bgn|cad|aud|nzd|грн|гривень|гривні)(?!\\p{L}))";
export const OTHER_CURRENCY_BEFORE = new RegExp(`${OTHER_CURRENCY}[\\s-]*$`, "iu");
export const OTHER_CURRENCY_AFTER = new RegExp(`^[\\s-]*${OTHER_CURRENCY}`, "iu");

const DURATION = "(?:(?:more|full|business|working|calendar|short)\\s+)?(?:days?|nights?|weeks?|fortnights?|months?|years?)(?!\\p{L})";
const SHORT_TIME = "(?:minutes?|hours?)(?!\\p{L})";
const DELIVERS = "(?:deliver|arriv|ship|dispatch)\\p{L}*";
// "You can get a firm offer today" is no delivery.
const GETS = "(?:gets?|receives?|expect|comes?|have\\s+(?:it|them))(?!\\p{L})(?!(?:\\s+(?!today|tonight)\\p{L}+){0,3}\\s+(?:offers?|answers?|reply)(?!\\p{L}))";
// "Today" is no delivery in "the dates that the page checked today".
const TODAY = "(?<!(?:confirmed|checked|signed|verified|answered)\\s+)(?:today|tonight)(?!\\p{L})";
// Up to this many words between two words of one part of a sentence. "and" starts a new part.
const words = (most) => `(?:[,:]?\\s+(?!(?:and|but|or)(?!\\p{L}))[\\p{L}\\p{N}'’-]+){0,${most}}[,:]?\\s+`;
const EURO_AFTER = new RegExp(`^${GAP}(?:euros?|eur)(?!\\p{L})`, "iu");
const EURO_BEFORE = /(?:€|(?<!\p{L})(?:eur|euros?))[\s-]*$/iu;
const CENTS_AFTER = new RegExp(`^\\s+(?:and\\s+)?(${CARDINAL}(?:${GAP}${CARDINAL})*)\\s+cents?(?!\\p{L})`, "iu");
const NOT_SIGNED_AFTER = new RegExp(`^(?:\\s*%|${GAP}(?:(?:cents?|per\\s*cent|grand|billions?|trillions?|bn|k|m)(?!\\p{L})|${SHORT_TIME}|${DURATION}))`, "iu");
const COSTS_BEFORE = /(?<!\p{L})(?:costs?|priced\s+at|price\s+(?:is|of))\s+$/iu;
// "May" and "march" next to a number are mostly verbs ("the third may not sign"). They are
// months with a capital letter, after "of" or after a word such as "on".
const VERB_MONTH = /^ma[yr]/iu;
const DATE_BEFORE = /(?<!\p{L})(?:on|by|until)[\s-]+(?:the[\s-]+)?(?:may[\s-]+|march[\s-]+)?$/iu;
// "On the third." is a day. "On the third try" is a count.
const DAY_END = /^\s*(?:$|[.,;:!?)])/u;
// "The price is one that nobody signed."
const NO_AMOUNT_AFTER = /^\s+(?:of|that|which|you)(?!\p{L})/iu;
const FOLLOWED_BY = /(?:followed|signed|given|made|checked)\s+by[\s-]+the[\s-]+$/iu;
// "Sept." is a month, not the end of a sentence.
const SENTENCE_END = /(?<!(?<!\p{L})sept)(?<=\p{L}{4})\.\s+$/iu;
const DELIVERS_BEFORE = new RegExp(`(?<!\\p{L})(?:${DELIVERS}|${GETS})[^.!?\\n]{0,40}$`, "iu");
const COUNTED_AFTER = /^\s+(?:shops?|stores?|sellers?|offers?|options?|ones?|dates?|rows?|try|request|round|answer)(?!\p{L})/iu;
const MONTH_AFTER = new RegExp(`^\\s+(?:of\\s+)?(${MONTH})`, "iu");
const MONTH_BEFORE = new RegExp(`(?<!\\p{L})(${MONTH})\\s+(?:the\\s+)?$`, "iu");

const RELATIVE = [
  /(?<!\p{L})(?:tomorrow|overnight|weekends?|christmas|new\s+year)(?!\p{L})/iu,
  /(?<!\p{L})(?:mon|tues|wednes|thurs|fri|satur|sun)days?(?!\p{L})/iu,
  /(?<!\p{L})on\s+(?:mon|tue|tues|wed|thu|thurs|fri|sat|sun)(?!\p{L})/iu,
  /(?<!\p{L})(?:same|next|following|coming|this)[\s-]+(?:(?:business|working)[\s-]+)?(?:day|week|month|morning|afternoon|evening)(?!\p{L})/iu,
  new RegExp(`(?<!\\p{L})(?:an?|(?:a\\s+)?few|several|some|(?:a\\s+)?couple\\s+of|in|within|within\\s+the|(?:in|by|later)\\s+the(?!\\s+day))\\s+${DURATION}`, "iu"),
  /(?<!\p{L})(?:end|start|beginning|middle)\s+of\s+(?:the|this|next)\s+(?:week|month|year)(?!\p{L})/iu,
  // "Try again in a few minutes" is no delivery date. "Delivers in a few hours" is one.
  new RegExp(`(?<!\\p{L})(?:${DELIVERS}|${GETS})${words(6)}${SHORT_TIME}`, "iu"),
  // "confirmed today" is no delivery date. "delivers today" is one.
  new RegExp(`(?<!\\p{L})(?:${DELIVERS}|${GETS})${words(10)}${TODAY}`, "iu"),
  new RegExp(`(?<!\\p{L})(?:today|tonight)(?:['’]s)?${words(3)}${DELIVERS}`, "iu"),
];
const PART_OF_MONTH = new RegExp(`(?<!\\p{L})(?:early|late|mid|middle\\s+of|start\\s+of|beginning\\s+of|end\\s+of)[\\s-]+(?:${MONTH})`, "iu");
const BARE_MONTH = new RegExp(`(?<!\\p{L})(?:${BEFORE_MONTH}(${MONTH})|(${MONTHS.filter((name) => name !== "may" && name !== "march").join("|")})(?!\\p{L}))`, "giu");

function monthNumber(name) {
  return MONTHS.findIndex((month) => month.startsWith(name.slice(0, 3).toLowerCase())) + 1;
}

/**
 * True when an ordinal between these two texts is a day: "on the third.", "arrives on the third
 * with". "Followed by the second." has no delivery, so it is not a day.
 */
export function isDayOfMonth(before, after) {
  if (!DATE_BEFORE.test(before)) return false;
  return DELIVERS_BEFORE.test(before) ? !COUNTED_AFTER.test(after) : DAY_END.test(after) && !FOLLOWED_BY.test(before);
}

/** The month next to a number, or undefined: "December. One is" and "December two shops" are no dates. */
function monthOf(before, after, value) {
  const month = MONTH_AFTER.exec(after) ?? (SENTENCE_END.test(before) ? null : MONTH_BEFORE.exec(before));
  if (!month || (value <= MIN_COUNT && COUNTED_AFTER.test(after))) return undefined;
  const isMonth = !VERB_MONTH.test(month[1]) || month[1].startsWith("M") || /^\s+of/iu.test(month[0]) || DATE_BEFORE.test(before);
  return isMonth ? monthNumber(month[1]) : undefined;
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
  // The end of the last price in euros, with its cents.
  let priceEnd = 0;
  const isSignedDay = (month, day) => days.some(([, m, d]) => m === month && d === day);

  for (const match of text.matchAll(NUMBER)) {
    if (match.index < priceEnd) continue;
    // The patterns need the last words only. A short part keeps the check of a long text fast.
    const before = text.slice(Math.max(0, match.index - 80), match.index);
    const end = match.index + match[0].length;
    const after = text.slice(end);
    const { value, ordinal } = read(match[0]);
    const month = monthOf(before, after, value);
    if (month) {
      if (!isSignedDay(month, value)) return false;
      continue;
    }
    const count = value <= Math.max(rowCount, MIN_COUNT);
    if (ordinal) {
      if ((isDayOfMonth(before, after) || !count) && !days.some(([, , day]) => day === value)) return false;
      continue;
    }
    if (NOT_SIGNED_AFTER.test(after) || OTHER_CURRENCY_AFTER.test(after) || OTHER_CURRENCY_BEFORE.test(before)) return false;
    const euro = EURO_AFTER.exec(after);
    if (euro || EURO_BEFORE.test(before) || (COSTS_BEFORE.test(before) && !NO_AMOUNT_AFTER.test(after))) {
      const cents = euro && CENTS_AFTER.exec(after.slice(euro[0].length));
      if (!amounts.has(value * 100 + (cents ? read(cents[1]).value : 0))) return false;
      if (cents) priceEnd = end + euro[0].length + cents[0].length;
      continue;
    }
    if (!count && !amounts.has(value * 100)) return false;
  }

  for (const [, named, bare] of text.matchAll(BARE_MONTH)) {
    if (!days.some(([, month]) => month === monthNumber(named ?? bare))) return false;
  }
  return true;
}
