// Unit tests for the shop's signed answer to a reservation (shared/offer.js).

import assert from "node:assert/strict";
import { before, test } from "node:test";
import * as fc from "fast-check";
import { ANSWER_REASONS, signAnswer, signStatement, verifyAnswer, verifyEnvelope } from "../../shared/offer.js";

const SHOP = "https://voltaudio-shop.pages.dev";
const OTHER_SHOP = "https://northbeam-electronics.pages.dev";
const NOW = new Date("2026-12-01T10:05:00.000Z");

async function makeKeyPair(kid) {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const privateJwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  const publicJwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  return { privateJwk, publicJwk: { kid, kty: publicJwk.kty, crv: publicJwk.crv, x: publicJwk.x } };
}

function reservation(changes = {}) {
  return {
    v: 1,
    kind: "reservation",
    ref: "7KQ2MXRA",
    shop: SHOP,
    reservation_id: "RSV-AB12CD34",
    answered_at: "2026-12-01T10:04:00.000Z",
    ...changes,
  };
}

function refusal(changes = {}) {
  return {
    v: 1,
    kind: "reservation_refused",
    ref: "7KQ2MXRA",
    shop: SHOP,
    reason: "out_of_stock",
    answered_at: "2026-12-01T10:04:00.000Z",
    ...changes,
  };
}

function offer() {
  return {
    v: 1,
    kind: "offer",
    ref: "7KQ2MXRA",
    shop: SHOP,
    item: { id: "sx-200", title: "Sonar SX-200" },
    price: { amount_minor: 18900, currency: "EUR" },
    city: "Kyiv",
    delivery_date: "2026-12-04",
    issued_at: "2026-12-01T10:00:00.000Z",
    expires_at: "2026-12-01T10:30:00.000Z",
    alternative: null,
  };
}

let k1;
let keys;

before(async () => {
  k1 = await makeKeyPair("k1");
  keys = { keys: [k1.publicJwk] };
});

test("ANSWER_REASONS lists the four refusal reasons of the shop server", () => {
  assert.deepEqual(ANSWER_REASONS, ["not_found", "out_of_stock", "expired", "duplicate"]);
});

test("a signed reservation answer verifies as answered", async () => {
  const envelope = await signAnswer(reservation(), k1.privateJwk, "k1");
  assert.equal(envelope.kid, "k1");
  const result = await verifyAnswer(envelope, { keys, expectedShop: SHOP });
  assert.deepEqual(result, { state: "answered", statement: reservation() });
});

test("a signed refusal verifies as answered for each reason", async () => {
  for (const reason of ANSWER_REASONS) {
    const envelope = await signAnswer(refusal({ reason }), k1.privateJwk, "k1");
    const result = await verifyAnswer(envelope, { keys, expectedShop: SHOP });
    assert.equal(result.state, "answered", reason);
    assert.equal(result.statement.reason, reason);
  }
});

test("signAnswer refuses a statement that is not an answer", async () => {
  const bad = [
    reservation({ reservation_id: undefined }),
    reservation({ reservation_id: "" }),
    reservation({ reason: "out_of_stock" }),
    refusal({ reason: "sold" }),
    refusal({ reservation_id: "RSV-AB12CD34" }),
    refusal({ ref: "bad" }),
    refusal({ answered_at: "yesterday" }),
    refusal({ v: 2 }),
    refusal({ kind: "offer" }),
    { ...refusal(), city: "Kyiv" },
  ].map((statement) => JSON.parse(JSON.stringify(statement)));
  for (const statement of bad) {
    await assert.rejects(signAnswer(statement, k1.privateJwk, "k1"), TypeError, JSON.stringify(statement));
  }
});

test("a changed field gives bad_signature", async () => {
  const envelope = await signAnswer(refusal(), k1.privateJwk, "k1");
  envelope.statement = { ...envelope.statement, reason: "duplicate" };
  assert.deepEqual(await verifyAnswer(envelope, { keys, expectedShop: SHOP }), { state: "unconfirmed", reason: "bad_signature" });
});

test("an answer of another shop gives wrong_shop", async () => {
  const envelope = await signAnswer(reservation({ shop: OTHER_SHOP }), k1.privateJwk, "k1");
  assert.deepEqual(await verifyAnswer(envelope, { keys, expectedShop: SHOP }), { state: "unconfirmed", reason: "wrong_shop" });
});

test("an unknown kid gives key_unavailable and a missing envelope gives bad_signature", async () => {
  const envelope = await signAnswer(reservation(), k1.privateJwk, "k9");
  assert.deepEqual(await verifyAnswer(envelope, { keys, expectedShop: SHOP }), { state: "unconfirmed", reason: "key_unavailable" });
  assert.deepEqual(await verifyAnswer(null, { keys, expectedShop: SHOP }), { state: "unconfirmed", reason: "bad_signature" });
  assert.deepEqual(await verifyAnswer({}, {}), { state: "unconfirmed", reason: "bad_signature" });
});

test("an offer envelope never verifies as an answer, and an answer never verifies as an offer", async () => {
  const offerEnvelope = await signStatement(offer(), k1.privateJwk, "k1");
  assert.equal((await verifyAnswer(offerEnvelope, { keys, expectedShop: SHOP })).state, "unconfirmed");
  for (const statement of [reservation(), refusal()]) {
    const answerEnvelope = await signAnswer(statement, k1.privateJwk, "k1");
    assert.equal((await verifyEnvelope(answerEnvelope, { keys, expectedShop: SHOP, now: NOW })).state, "unconfirmed");
  }
});

test("property: any change of one statement field fails the check", async () => {
  const envelope = await signAnswer(refusal(), k1.privateJwk, "k1");
  const fields = Object.keys(envelope.statement);
  await fc.assert(
    fc.asyncProperty(fc.constantFrom(...fields), fc.oneof(fc.string(), fc.integer(), fc.constant(null)), async (field, value) => {
      fc.pre(envelope.statement[field] !== value);
      const changed = { ...envelope, statement: { ...envelope.statement, [field]: value } };
      const result = await verifyAnswer(changed, { keys, expectedShop: SHOP });
      assert.equal(result.state, "unconfirmed");
    }),
    { numRuns: 200 },
  );
});
