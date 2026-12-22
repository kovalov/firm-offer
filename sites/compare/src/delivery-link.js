// The link from a reserved demo offer to "Report a delivery (demo)" on the page of its shop.
//
// The link gives the offer code after "#", so the browser sends it to no server. Only the buyer
// has this code: the page of the shop shows no codes.

/**
 * Return the address for a reserved offer, or null when the item is not a demo item of the shop.
 *
 * shop: an entry of shops.js. statement: the signed statement of the offer.
 */
export function deliveryLink(shop, statement) {
  if (!shop?.demoItems?.includes(statement?.item?.id)) return null;
  return `${shop.origin}/#delivery=${encodeURIComponent(statement.ref)}`;
}
