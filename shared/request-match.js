// Compare a signed offer with the request in the buyer's form.
//
// A shop agent is a model: it can ask its shop for another city or another item than the
// buyer asked for. The shop then signs a correct offer for the wrong thing. The signature
// check cannot find that, so the page also compares the signed statement with the form.
// This module is pure. It runs in the browser and in Node.

// Words for the kind of product. A buyer adds them to a model name ("Halo H3 headphones"),
// and a title often leaves them out. They do not name a model, so they can be missing.
const GENERAL_WORDS = new Set([
  "a", "an", "and", "the", "for", "with", "new", "audio", "bluetooth", "wireless", "portable", "over", "on", "in", "ear", "open",
  "headphone", "headphones", "headset", "earphone", "earphones", "earbud", "earbuds", "buds", "speaker", "speakers",
]);

/**
 * Return letters and digits only, in lower case, so "SX-200" and "sx200" match. The catalog
 * search of the shops uses the same rule (shop-server/handlers.js).
 */
function fold(text) {
  return String(text).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

/**
 * Return each word of a name and each join of words that stand together, in lower case. word
 * is the pattern of one word. Joins longer than maxLength are left out: a shop can sign a very
 * long title, and the page must stay fast.
 */
function nameParts(name, word, maxLength) {
  const words = String(name).toLowerCase().match(word) ?? [];
  const parts = new Set();
  for (let start = 0; start < words.length; start += 1) {
    let part = "";
    for (let end = start; end < words.length; end += 1) {
      part += words[end];
      if (part.length > maxLength) break;
      parts.add(part);
    }
  }
  return parts;
}

/**
 * Return true when both texts have the same letters and digits.
 */
export function sameName(a, b) {
  return fold(a) === fold(b);
}

/**
 * Return the city of the list that a text names, or null when it names no city or more than one.
 */
export function cityInText(text, cities) {
  const words = new Set(String(text ?? "").toLowerCase().match(/\p{L}+/gu) ?? []);
  const named = cities.filter((city) => words.has(city.toLowerCase()));
  return named.length === 1 ? named[0] : null;
}

/**
 * Compare a verified statement with the request of the buyer.
 *
 * The city must be the same. The item matches when one of these is true:
 * 1. Each word of the product is in the title or the id of the item, except GENERAL_WORDS.
 *    Letters and digits are separate words here, so "SX-200", "sx200" and "SX 200" match
 *    "Sonar SX-200", but "SX-20" does not.
 * 2. The product holds the full id or the full title (without a part in parentheses), with
 *    more words around it, such as "Sonar SX-200 black".
 * A product of general words only matches each item, so the page shows the signed item in the
 * row. The titles come from the shop: this rule finds a mistake of a shop agent, and it does
 * not prove that a title is true.
 * request: { product, city }. A null part is not known (a message typed in the chat) and is
 * not compared.
 * Return null for a match, "city_mismatch" or "item_mismatch".
 */
export function requestMismatch(statement, { product, city }) {
  if (city !== null && statement.city !== city) return "city_mismatch";
  if (product === null) return null;
  const { id, title } = statement.item;
  const words = String(product).split(/\s+/).map(fold).filter((word) => word !== "");
  const longest = Math.max(0, ...words.map((word) => word.length));
  const signed = [title, id].map((name) => nameParts(name, /\p{L}+|\p{N}+/gu, longest));
  if (words.every((word) => GENERAL_WORDS.has(word) || signed.some((parts) => parts.has(word)))) return null;
  const asked = nameParts(product, /[\p{L}\p{N}]+/gu, String(product).length);
  return [id, title.replace(/\([^)]*\)/g, "")].some((name) => asked.has(fold(name))) ? null : "item_mismatch";
}
