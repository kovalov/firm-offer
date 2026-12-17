// The link between the local action check_offers (site-actions.js) and the page (app.js).
// The runtime imports site-actions.js during boot, before the page has its consent gate.
// app.js sets the handler after boot. Until then check_offers fails, so no offer is
// read without the gate.

let handler = null;

export function setOfferCheck(fn) {
  handler = fn;
}

export async function runOfferCheck(refs) {
  if (typeof handler !== "function") {
    throw new Error("The offer check is not ready. Reload the page and try again.");
  }
  return handler(refs);
}
