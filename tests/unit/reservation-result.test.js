// What the page says after a reservation: the signed answer of the shop decides.

import assert from "node:assert/strict";
import { before, test } from "node:test";
import { signAnswer } from "../../shared/offer.js";
import { reservationState } from "../../shared/reservation-result.js";

const SHOP = "https://voltaudio-shop.pages.dev";
const REF = "7KQ2MXRA";
const ID = "RSV-TEST2345";
let own;
let other;

async function makeKey() {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const { kty, crv, x } = await crypto.subtle.exportKey("jwk", pair.publicKey);
  return { privateJwk: await crypto.subtle.exportKey("jwk", pair.privateKey), keys: { keys: [{ kid: "k1", kty, crv, x }] } };
}

before(async () => {
  [own, other] = await Promise.all([makeKey(), makeKey()]);
});

const sign = (changes, key = own) => signAnswer({ v: 1, ref: REF, shop: SHOP, answered_at: "2026-12-25T10:04:00.000Z", ...changes }, key.privateJwk, "k1");
const held = (changes = {}, key) => sign({ kind: "reservation", reservation_id: ID, ...changes }, key);
const refusal = (reason, changes = {}, key) => sign({ kind: "reservation_refused", reason, ...changes }, key);
const read = (result) => reservationState(result, { shop: SHOP, ref: REF, keys: own.keys });
const RESERVED = { reserved: true, reservation_id: ID };

test("a signed reservation with the same number is reserved", async () => {
  assert.deepEqual(await read({ ...RESERVED, answer: await held() }), { status: "reserved", reservation_id: ID, signed: true });
});

test("the signed refusal wins over an unsigned reservation", async () => {
  assert.deepEqual(await read({ ...RESERVED, answer: await refusal("out_of_stock") }), { status: "out_of_stock", refused: "out_of_stock" });
});

test("a reservation without a signed answer that fits is reserved, but not signed", async () => {
  const unsigned = { status: "reserved", reservation_id: ID, signed: false };
  assert.deepEqual(await read(RESERVED), unsigned);
  for (const answer of [
    await held({}, other),
    await held({ ref: "ABCDEFGH" }),
    await held({ shop: "https://other.example" }),
    await held({ reservation_id: "RSV-OTHER234" }),
    await refusal("out_of_stock", { ref: "ABCDEFGH" }),
    { statement: {}, signature: "x", kid: "k1" },
  ]) assert.deepEqual(await read({ ...RESERVED, answer }), unsigned);
});

test("only a signed refusal that breaks the promise marks the offer as refused", async () => {
  for (const reason of ["out_of_stock", "not_found"]) {
    assert.deepEqual(await read({ ok: false, reason, answer: await refusal(reason) }), { status: reason, refused: reason });
    assert.deepEqual(await read({ ok: false, reason }), { status: reason });
    assert.deepEqual(await read({ ok: false, reason, answer: await refusal(reason, {}, other) }), { status: reason });
  }
  for (const reason of ["duplicate", "expired"]) assert.deepEqual(await read({ ok: false, reason, answer: await refusal(reason) }), { status: reason });
});

test("a result of the page itself keeps its reason", async () => {
  for (const reason of ["popup_blocked", "window_closed", "failed", "cancelled"]) assert.deepEqual(await read({ ok: false, reason }), { status: reason });
});
