// Unit tests for the signed report of a delivery (shared/offer.js) and for the link to
// "Report a delivery (demo)" (sites/compare/src/delivery-link.js).

import assert from "node:assert/strict";
import { before, test } from "node:test";
import { newSigningJwk } from "../../scripts/gen-shop-key.mjs";
import { deliveryResult, latestStartedDate, signAnswer, signDelivery, verifyAnswer, verifyDelivery, verifyEnvelope, verifyStockChange } from "../../shared/offer.js";
import { deliveryLink } from "../../sites/compare/src/delivery-link.js";
import { SHOPS } from "../../sites/compare/src/shops.js";
import { DEMO_ITEMS } from "../../sites/shop-volta/demo-items.js";

const SHOP = "https://voltaudio-shop.pages.dev";
let jwk;
let keys;

function report(changes = {}) {
  return { v: 1, kind: "delivery_report", ref: "7KQ2MXRA", shop: SHOP, delivered_on: "2026-12-22", source: "shop", reported_at: "2026-12-22T10:00:00.000Z", ...changes };
}

before(async () => {
  jwk = await newSigningJwk();
  keys = { keys: [{ kid: "k1", kty: jwk.kty, crv: jwk.crv, x: jwk.x }] };
});

test("a signed report passes the check for both sources", async () => {
  for (const source of ["shop", "demo-owner"]) {
    const envelope = await signDelivery(report({ source }), jwk, "k1");
    assert.deepEqual(await verifyDelivery(envelope, { keys, expectedShop: SHOP }), { state: "reported", statement: report({ source }) });
  }
});

test("the shop does not sign a report with another field, source, date or time", async () => {
  const bad = [
    { source: "watchdog" }, { delivered_on: "2026-02-30" }, { delivered_on: "22.12.2026" }, { delivered_on: null }, { reported_at: "today" },
    { ref: "short" }, { kind: "reservation" }, { v: 2 }, { city: "Kyiv" }, { result: "on_time" },
  ];
  for (const changes of bad) await assert.rejects(signDelivery(report(changes), jwk, "k1"), TypeError, JSON.stringify(changes));
});

test("a changed report and a report of another shop fail", async () => {
  const envelope = await signDelivery(report(), jwk, "k1");
  const changed = { ...envelope, statement: report({ delivered_on: "2026-12-20" }) };
  assert.deepEqual(await verifyDelivery(changed, { keys, expectedShop: SHOP }), { state: "unconfirmed", reason: "bad_signature" });
  assert.deepEqual(await verifyDelivery(envelope, { keys, expectedShop: "https://other.example" }), { state: "unconfirmed", reason: "wrong_shop" });
  assert.deepEqual(await verifyDelivery(envelope, { keys: { keys: [] }, expectedShop: SHOP }), { state: "unconfirmed", reason: "key_unavailable" });
  assert.equal((await verifyDelivery(null)).state, "unconfirmed");
});

test("a report is no offer, answer or stock change, and an answer is no report", async () => {
  const envelope = await signDelivery(report(), jwk, "k1");
  const options = { keys, expectedShop: SHOP, now: new Date("2026-12-22T10:00:00.000Z") };
  for (const verify of [verifyEnvelope, verifyAnswer, verifyStockChange]) assert.equal((await verify(envelope, options)).reason, "bad_signature");
  const answer = await signAnswer({ v: 1, kind: "reservation", ref: "7KQ2MXRA", shop: SHOP, reservation_id: "RSV-1", answered_at: "2026-12-22T10:00:00.000Z" }, jwk, "k1");
  assert.equal((await verifyDelivery(answer, options)).reason, "bad_signature");
});

test("the promised day and an earlier day are on time, the next day is late", () => {
  assert.equal(deliveryResult("2026-12-31", "2026-12-31"), "on_time");
  assert.equal(deliveryResult("2026-12-31", "2026-12-30"), "on_time");
  assert.equal(deliveryResult("2026-12-31", "2027-01-01"), "late");
});

test("the latest started date is the date in UTC+14", () => {
  assert.equal(latestStartedDate(Date.parse("2026-12-22T09:59:59.999Z")), "2026-12-22");
  assert.equal(latestStartedDate(Date.parse("2026-12-22T10:00:00.000Z")), "2026-12-23");
});

test("only a demo item gets the link, and the code comes after #", () => {
  const volta = SHOPS.find((shop) => shop.id === "volta");
  const statement = { ref: "7KQ2MXRA", item: { id: "echo-mini" } };
  assert.equal(deliveryLink({ ...volta, origin: SHOP }, statement), `${SHOP}/#delivery=7KQ2MXRA`);
  assert.equal(deliveryLink(volta, { ...statement, item: { id: "sx-200" } }), null);
  assert.equal(deliveryLink(SHOPS.find((shop) => shop.id === "northbeam"), statement), null);
  assert.equal(deliveryLink(volta, undefined), null);
});

test("the page and the shop have the same demo items", () => {
  assert.deepEqual(SHOPS.find((shop) => shop.id === "volta").demoItems, DEMO_ITEMS);
});
