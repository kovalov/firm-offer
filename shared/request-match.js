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
  "noise", "cancelling", "canceling",
]);

// Words that name another model of the same family: "Nova Pro Max" is not "Nova Pro".
const MODEL_WORDS = new Set(["pro", "max", "plus", "mini", "ultra", "lite"]);

// The page reads only the start of a title or an id. A shop can sign a very long one, and the
// page must stay fast.
const MAX_NAME_LENGTH = 200;

const WORD = /[\p{L}\p{N}]+/gu;
const LETTERS_OR_DIGITS = /\p{L}+|\p{N}+/gu;

/**
 * Return the text in lower case. A plus sign at the end of a word names another model, so it
 * becomes the word "plus": "H3+" is not "H3". In "H3+case" and "H3 + case" the plus sign only
 * joins two things.
 */
function plain(text) {
  return String(text).normalize("NFKC").toLowerCase().replace(/(?<=[\p{L}\p{N}])\++(?![\p{L}\p{N}+])/gu, " plus ");
}

/**
 * Return the start of a name. NFKC can make a text many times longer, so cut it again after it.
 */
function startOf(name) {
  return name.slice(0, MAX_NAME_LENGTH).normalize("NFKC").slice(0, MAX_NAME_LENGTH);
}

/**
 * Return letters and digits only, in lower case, so "SX-200" and "sx200" match.
 */
function fold(text) {
  return plain(text).replace(/[^\p{L}\p{N}]+/gu, "");
}

/**
 * Return each word of a name and each join of words that stand together, in lower case. word
 * is the pattern of one word.
 */
function nameParts(name, word) {
  const words = plain(name).match(word) ?? [];
  const parts = new Set();
  for (let start = 0; start < words.length; start += 1) {
    for (let end = start + 1; end <= words.length; end += 1) parts.add(words.slice(start, end).join(""));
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
 *    "Sonar SX-200", but "SX-20" does not. When the product has a word of MODEL_WORDS, the
 *    title (without a part in parentheses) must have no other word of MODEL_WORDS: "Nova Pro"
 *    does not match "Nova Pro Max", but "Echo" matches "Echo Mini".
 * 2. The product holds the full id or the full title (without a part in parentheses), with
 *    more words around it, such as "Sonar SX-200 black". None of these words is one of
 *    MODEL_WORDS that the item does not have.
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
  const [id, title] = [statement.item.id, statement.item.title].map(startOf);
  const asked = startOf(product);
  const words = plain(asked).match(WORD) ?? [];
  const signed = new Set([title, id].flatMap((name) => [...nameParts(name, LETTERS_OR_DIGITS)]));
  const name = title.replace(/\([^()]*\)/g, "");
  if (words.every((word) => GENERAL_WORDS.has(word) || signed.has(word))) {
    const asksModel = words.some((word) => MODEL_WORDS.has(word));
    const otherModel = (plain(name).match(WORD) ?? []).some((word) => MODEL_WORDS.has(word) && !words.includes(word));
    return asksModel && otherModel ? "item_mismatch" : null;
  }
  if (words.some((word) => MODEL_WORDS.has(word) && !signed.has(word))) return "item_mismatch";
  const askedNames = nameParts(asked, WORD);
  return [id, name].some((text) => askedNames.has(fold(text))) ? null : "item_mismatch";
}

/**
 * Return true when the answer of a shop's own catalog search shows that the shop does not sell
 * the product. items is the list that the find_items action of the shop gave for the words of
 * the product. The search gives near items too, so each item goes through the rule of
 * requestMismatch: "Pulse Mini" is not "Echo Mini".
 * Return false when the page cannot know: the answer is not a list of items, or the product has
 * no word that names a model and that a catalog search can use (2 characters or more).
 */
export function catalogLacks(items, product) {
  if (typeof product !== "string" || !Array.isArray(items)) return false;
  if (!items.every((item) => typeof item?.id === "string" && typeof item.title === "string")) return false;
  const words = plain(startOf(product)).match(WORD) ?? [];
  if (!words.some((word) => word.length >= 2 && !GENERAL_WORDS.has(word))) return false;
  return items.every((item) => requestMismatch({ item }, { product, city: null }) !== null);
}
