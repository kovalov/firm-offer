// The shops that the assistant did not ask. A model can leave out a shop that its
// instructions name. The page then says so, because a missing row looks like a shop that
// does not exist.

export const NOT_ASKED = "not_asked";

/**
 * Add an "unconfirmed" row with the reason "not_asked" for each shop without a row.
 *
 * rows: Map shopOrigin -> RowResult of one complete message. A Map without rows stays without
 * rows: that message asked no shop.
 * shops: the shop list of the page. A shop with expected: false gets no such row.
 * Return a new Map in the order of the shop list. The rows that exist do not change.
 */
export function addUnaskedShops(rows, shops) {
  const full = new Map();
  if (rows.size === 0) return full;
  for (const shop of shops) {
    if (rows.has(shop.origin)) full.set(shop.origin, rows.get(shop.origin));
    else if (shop.expected !== false) full.set(shop.origin, { shop, state: "unconfirmed", reason: NOT_ASKED });
  }
  return full;
}
