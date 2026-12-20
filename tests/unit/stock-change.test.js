// Unit tests for the signed stock change of a demo item (shared/offer.js): the shop signs it
// when a visitor uses "Shop owner (demo)", and the public ledger checks it.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { before, test } from "node:test";
import { DEMO_STOCK_LEVELS, signAnswer, signStockChange, verifyAnswer, verifyEnvelope, verifyStockChange } from "../../shared/offer.js";

const SHOP = "https://voltaudio-shop.pages.dev";
let jwk;
let keys;

function change(changes = {}) {
  return { v: 1, kind: "demo_stock_change", shop: SHOP, item_id: "echo-mini", stock: 1, source: "demo-owner", changed_at: "2026-12-20T10:00:00.000Z", ...changes };
}

before(async () => {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  keys = { keys: [{ kid: "k1", kty: jwk.kty, crv: jwk.crv, x: jwk.x }] };
});

test("a signed stock change passes the check for each allowed level", async () => {
  assert.deepEqual(DEMO_STOCK_LEVELS, [0, 1, 5]);
  for (const stock of DEMO_STOCK_LEVELS) {
    const envelope = await signStockChange(change({ stock }), jwk, "k1");
    assert.deepEqual(await verifyStockChange(envelope, { keys, expectedShop: SHOP }), { state: "changed", statement: change({ stock }) });
  }
});

test("the shop does not sign another level, source, or field", async () => {
  for (const bad of [{ stock: 2 }, { stock: "1" }, { stock: -1 }, { source: "signed_answer" }, { item_id: "" }, { changed_at: "today" }, { city: "Kyiv" }]) {
    await assert.rejects(signStockChange(change(bad), jwk, "k1"), TypeError, JSON.stringify(bad));
  }
});

test("a changed statement and a change of another shop fail", async () => {
  const envelope = await signStockChange(change(), jwk, "k1");
  assert.deepEqual(await verifyStockChange({ ...envelope, statement: change({ stock: 5 }) }, { keys, expectedShop: SHOP }), { state: "unconfirmed", reason: "bad_signature" });
  assert.deepEqual(await verifyStockChange(envelope, { keys, expectedShop: "https://other.example" }), { state: "unconfirmed", reason: "wrong_shop" });
});

test("a stock change is not an offer and not an answer, and an answer is not a stock change", async () => {
  const envelope = await signStockChange(change(), jwk, "k1");
  assert.equal((await verifyEnvelope(envelope, { keys, expectedShop: SHOP, now: new Date("2026-12-20T10:00:00.000Z") })).reason, "bad_signature");
  assert.equal((await verifyAnswer(envelope, { keys, expectedShop: SHOP })).reason, "bad_signature");
  const answer = await signAnswer({ v: 1, kind: "reservation", ref: "7KQ2MXRA", shop: SHOP, reservation_id: "RSV-1", answered_at: "2026-12-20T10:00:00.000Z" }, jwk, "k1");
  assert.equal((await verifyStockChange(answer, { keys, expectedShop: SHOP })).reason, "bad_signature");
});

test("the demo items of Volta Audio are the demo items of the ledger", async () => {
  const { DEMO_ITEMS } = await import("../../sites/shop-volta/demo-items.js");
  const toml = readFileSync(new URL("../../worker/wrangler.toml", import.meta.url), "utf8");
  const ledger = toml.match(/^DEMO_ITEMS\s*=\s*"([^"]*)"/m)[1].split(",").filter((entry) => entry.startsWith(`${SHOP}#`));
  assert.deepEqual(DEMO_ITEMS.map((id) => `${SHOP}#${id}`), ledger);
});
