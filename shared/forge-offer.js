// Make forged copies of a signed offer for the check page, so that a visitor can try to
// cheat the check.
//
// Each forgery changes one field and keeps the signature of the shop. The signature covers
// the full statement, so the check must refuse each forgery. This module checks nothing and
// sends nothing.
//
// This module runs in the browser and in Node. It uses only Web APIs.

import { isCalendarDate } from "./offer.js";

const DAY_MS = 86_400_000;
const LOW_PRICE_MINOR = 100;

function lowerPrice(price) {
  if (!price || price.amount_minor <= 1) return null;
  return { ...price, amount_minor: price.amount_minor > LOW_PRICE_MINOR ? LOW_PRICE_MINOR : 1 };
}

function dayBefore(date) {
  const day = date ? new Date(Date.parse(date) - DAY_MS).toISOString().slice(0, 10) : null;
  // The day before 0000-01-01 has another format, so it is not a calendar date.
  return isCalendarDate(day) ? day : null;
}

/**
 * Return the forgeries that this envelope permits: { kind, from, to, envelope }.
 *
 * kind is "price", "delivery", "shop" or "expiry". from and to are the values of the changed
 * field, and to is always different from from. An out-of-stock answer has no price and no
 * date, so it gives only "shop" and "expiry".
 *
 * envelope must have a valid signature (the envelope that checkOffer returns). shops is a list
 * of shop origins. The check reads the key from the shop in the statement, so give only shops
 * that the page is permitted to contact and that publish a key.
 */
export function forgeries(envelope, { shops, now = new Date() }) {
  // A shop can send more than these three parts, also a value that JSON cannot hold.
  const { statement, signature, kid } = envelope;
  const changes = [
    ["price", "price", lowerPrice(statement.price)],
    ["delivery", "delivery_date", dayBefore(statement.delivery_date)],
    ["shop", "shop", shops.find((shop) => shop !== statement.shop) ?? null],
    ["expiry", "expires_at", new Date(Math.max(now.getTime(), Date.parse(statement.expires_at)) + DAY_MS).toISOString()],
  ];
  return changes
    .filter(([, , to]) => to !== null)
    .map(([kind, field, to]) => ({
      kind,
      from: statement[field],
      to,
      envelope: { statement: { ...statement, [field]: to }, signature, kid },
    }));
}
