// Make the promise record of each shop from the entries of the ledger's hash chain
// (GET /ledger/entries). The module is pure: promises.js and the unit tests use it.
//
// One promise has at most one outcome and one delivery. A later outcome replaces an earlier one,
// as in replayChain (ledger-chain.js).

import { deliveryResult } from "./offer.js";

/** The outcomes in the order of the counts. "open" is a promise without an outcome. */
export const OUTCOMES = ["kept", "broken", "unknown", "open"];

function outcomeName(outcome) {
  if (outcome === "kept" || outcome === "broken") return outcome;
  return outcome === "overdue_unknown" ? "unknown" : "open";
}

/**
 * Return [{ shop, promises, counts }], the shop with the most promises first.
 *
 * Each promise has { id, item, price, deliveryDate, issuedAt, outcome, delivery, origin }, the
 * oldest first. origin says what the record is:
 * - "signed": the shop signed the offer;
 * - "demo-signed": the shop signed the offer, and it is for a demo item that anyone can order;
 * - "example": the operator added the record, and nobody signed it.
 * counts has the number of promises for each outcome, apart for each origin. Call verifyChain
 * (ledger-chain.js) first: this function trusts the entries.
 */
export function promiseRecords(entries) {
  const promises = new Map();
  for (const { body } of entries) {
    const known = promises.get(body.promise_id);
    if (body.type === "promise") {
      promises.set(body.promise_id, {
        id: body.promise_id,
        shop: body.shop,
        item: body.item.title,
        price: body.price,
        deliveryDate: body.delivery_date,
        issuedAt: body.issued_at,
        origin: body.demo !== true ? "signed" : body.signed_sha256 ? "demo-signed" : "example",
        outcome: "open",
        delivery: null,
      });
    } else if (body.type === "outcome" && known) {
      known.outcome = outcomeName(body.outcome);
    } else if (body.type === "delivery" && known) {
      known.delivery = { on: body.delivered_on, result: deliveryResult(known.deliveryDate, body.delivered_on) };
      // The shop reported the delivery, so the outcome is not unknown.
      if (known.outcome === "unknown") known.outcome = "open";
    }
  }
  const shops = new Map();
  for (const promise of promises.values()) {
    if (!shops.has(promise.shop)) shops.set(promise.shop, { shop: promise.shop, promises: [], counts: {} });
    const record = shops.get(promise.shop);
    record.promises.push(promise);
    record.counts[promise.origin] ??= Object.fromEntries(OUTCOMES.map((outcome) => [outcome, 0]));
    record.counts[promise.origin][promise.outcome] += 1;
  }
  for (const record of shops.values()) record.promises.sort((a, b) => Date.parse(a.issuedAt) - Date.parse(b.issuedAt));
  return [...shops.values()].sort((a, b) => b.promises.length - a.promises.length || a.shop.localeCompare(b.shop));
}
