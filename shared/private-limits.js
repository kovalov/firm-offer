// Find a maximum price or a needed-by date that the buyer wrote in a text.
//
// The form has private fields for both limits: they never leave the page. But the text of the
// product field and of the chat goes to the AI model, and an agent can send it to the shops.
// So the page checks these texts before it sends them (sites/compare/src/limit-notice.js).
//
// The check reads the usual English forms with digits, and a few Ukrainian and Russian ones. It
// does not read an amount in words, such as "a hundred euros". It can also find a limit where there is none, so the page lets the buyer
// send the text. This module is pure. It runs in the browser and in Node.

// Each quantifier below has a small limit, so a long text cannot make the check slow.
// The patterns are in small letters, because the "i" flag makes them slow to build.
const START = String.raw`(?<![\p{L}\p{N}])`;
const END = String.raw`(?![\p{L}\p{N}])`;
const AMOUNT = String.raw`\d{1,9}(?:[.,]\d{1,3}){0,3}k?`;
const CURRENCY = String.raw`(?:[€$£₴]|(?:eur|euros?|usd|uah|gbp|dollars?|bucks|pounds?|hryvnias?|грн|гривень|євро|евро)${END})`;
const AMOUNT_WITH_CURRENCY = new RegExp(
  String.raw`(?:[€$£₴]|${START}(?:eur|usd|uah|gbp))\s{0,3}\d|${START}${AMOUNT}\s{0,3}${CURRENCY}`, "u",
);

const MONTH = String.raw`(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|січня|лютого|березня|квітня|травня|червня|липня|серпня|вересня|жовтня|листопада|грудня|января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря)`;

// Two digits or more: "AirPods Max 2" is a product. A unit after the number, such as "up to 40
// hours", or a month means that it is not a price.
const PRICE_WORD = String.raw`(?:under|below|(?:less|lower|cheaper) than|(?:no|not|never|cannot|\p{L}{1,8}n['’]?t|pay|spend)(?: \p{L}{1,8}){0,2} (?:more|higher) than|up to|at most|not over|max(?:imum)?\.?(?: price)?|budget|ceiling|(?:price )?limit|can (?:pay|spend)|до|не дорожче|не дороже|не більше|не больше|максимум|бюджет)`;
const FILLER = String.raw`(?:\s{0,3}(?:[:=~≈]|(?:is|of|about|around|only|approx\.?|approximately|up to)(?!\p{L}))){0,3}`;
const UNIT = String.raw`(?:\s{0,3}(?:%|(?:h|hrs?|hours?|min(?:utes?)?|days?|weeks?|months?|years?|g|grams?|kg|lbs?|oz|mm|cm|m|meters?|metres?|inch(?:es)?|db|k?hz|ohms?|w|watts?|mah|gb)${END}))`;
const PRICE_LIMIT = new RegExp(
  String.raw`${START}${PRICE_WORD}(?!\p{L})${FILLER}\s{0,3}(?=\d[\d.,]{0,3}[\dk])${AMOUNT}(?![\d.,]{0,3}\d)(?!${UNIT}|\s{0,3}${MONTH}${END})${END}`, "u",
);
// "150 max", "150 at most", "150 or less" and "<150". "Sonos 100 Max speaker" is a product, so
// "max" must end its part of the text or come before a small word.
const PRICE_LIMIT_AFTER = new RegExp(
  String.raw`${START}\d[\d.,]{0,8}\d\s{1,3}(?:max(?:imum)?(?=\s{0,3}(?:[,.;:!?)]|$|(?:please|for|to|and|by|delivered)${END}))|(?:at most|or (?:less|under|below|cheaper))${END})|(?:<|≤)\s{0,3}=?\s{0,3}\d{2}`, "u",
);

const DAY = String.raw`\d{1,2}(?:st|nd|rd|th)?`;
const FULL_DATE = String.raw`(?:\d{4}-\d{2}-\d{2}|\d{1,2}[./]\d{1,2}[./](?:\d{4}|\d{2})|${DAY}\s{1,3}(?:of\s{1,3})?${MONTH}|${MONTH}\s{1,3}${DAY})`;
// A day name needs no word before it. A short name does: "Sun" and "Sat" are also other words.
const NEAR_DAY = String.raw`(?:today|tonight|tomorrow|(?:mon|tues|wednes|thurs|fri|satur|sun)day|(?:next|this) (?:week|weekend|month)|сьогодні|завтра|сегодня)`;
const PERIOD = String.raw`(?:(?:the )?end of (?:the )?(?:day|week|month|year)|the weekend|christmas|new year)`;
const NAMED_DAY = String.raw`(?:${PERIOD}|mon|tues?|wed|thu(?:rs?)?|fri|sat|sun|${MONTH}|(?:the )?\d{1,2}(?:st|nd|rd|th))`;
// "for 5.1 surround" is sound, but "by 5.1" is a date.
const DATE_LIMIT = new RegExp(
  String.raw`${START}(?:${FULL_DATE}|${NEAR_DAY}|(?:by|before|until|till|on|for|deadline|(?:no|not) later than)(?!(?<=on|for) [257]\.1${END})(?:\s{0,3}[:=]|\s{1,3}is${END})?\s{1,3}(?:${NAMED_DAY}|\d{1,2}[./]\d{1,2})|within\s{1,3}(?:an?|\d{1,2})\s{1,3}(?:hours?|days?|weeks?)|in\s{1,3}(?:an?|\d{1,2})\s{1,3}(?:days?|weeks?))${END}`, "u",
);

/**
 * Return "price", "date" or "both" when the text has a maximum price, a needed-by date or both.
 * Return null when it has none of them.
 */
export function limitInText(text) {
  const value = String(text ?? "").normalize("NFKC").toLowerCase().replace(/\s+/gu, " ");
  const price = AMOUNT_WITH_CURRENCY.test(value) || PRICE_LIMIT.test(value) || PRICE_LIMIT_AFTER.test(value);
  const date = DATE_LIMIT.test(value);
  if (price && date) return "both";
  if (price) return "price";
  return date ? "date" : null;
}
