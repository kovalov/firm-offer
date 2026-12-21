// Find the item that a request names. This module is pure. It runs in the browser and in Node.

/**
 * Return letters and digits only, in lower case, as the catalog search (shop-server/handlers.js).
 * A plus sign names another model, so it stays as a word: "H3+" is not "H3".
 */
function fold(text) {
  return String(text).toLowerCase().replaceAll("+", "plus").replace(/[^\p{L}\p{N}]+/gu, "");
}

/**
 * Return the one item with this id, this title, or this title without its note in parentheses,
 * such as "(demo: last unit)". Return null when no item has the name or more than one has it.
 *
 * The match is exact: "Halo H3 Pro" is not "Halo H3", and the shop must not sign an offer for
 * another model. The agent then gets the near items and selects one, or says that there is none.
 */
export function itemByName(items, product) {
  const name = fold(product);
  if (!name) return null;
  const full = items.filter(({ id, title }) => fold(id) === name || fold(title) === name);
  const found = full.length ? full : items.filter(({ title }) => fold(title.replace(/\([^)]*\)/g, "")) === name);
  return found.length === 1 ? found[0] : null;
}
