// What a message typed in the chat asks for. The form and the "Ask for delivery options" button
// tell the page this without a guess. For a typed message the page reads only these two facts
// from the text. No model takes part.

/** Return true when the text asks for delivery options, so the page must start round 2. */
export function asksForOptions(text) {
  return /\bdelivery\s+options?\b/i.test(String(text ?? ""));
}

/**
 * Return true when the text names one of the shops, by its full name or by the first word of the
 * name, such as "Volta". The buyer then chose the shops, so a shop that the assistant did not ask
 * is not missing.
 */
export function namesShop(text, shops) {
  const words = new Set(String(text ?? "").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
  return shops.some((shop) => words.has(shop.name.toLowerCase().split(/\s+/)[0]));
}

/**
 * Return true when the rows of a typed round 2 belong to the table that the page shows. One shop
 * or more must have an offer in both, and each such pair must have the same item and city. An
 * expired row of the table keeps the item and the city of its old offer (expireRow in app.js).
 * Rows without a confirmed offer give no new table, so they belong to a table that has rows.
 */
export function sameOffers(shown, rows) {
  if (shown.size === 0) return false;
  if (![...rows.values()].some((row) => row.state === "confirmed")) return true;
  let pairs = 0;
  for (const [origin, row] of rows) {
    const before = shown.get(origin);
    const old = before?.statement ?? before;
    if (row.state !== "confirmed" || !old?.item || !old.city) continue;
    if (old.item.id !== row.statement.item.id || old.city !== row.statement.city) return false;
    pairs += 1;
  }
  return pairs > 0;
}
