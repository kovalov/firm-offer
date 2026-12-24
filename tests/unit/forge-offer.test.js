import assert from "node:assert/strict";
import { before, test } from "node:test";
import * as fc from "fast-check";
import { canonicalJson } from "../../shared/canonical-json.js";
import { forgeries } from "../../shared/forge-offer.js";
import { signStatement } from "../../shared/offer.js";
import { checkOffer } from "../../shared/offer-verify.js";

const VOLTA = "https://voltaudio-shop.pages.dev";
const NORTHBEAM = "https://northbeam-electronics.pages.dev";
const SHOPS = [VOLTA, NORTHBEAM];
const NOW = new Date("2026-12-01T10:05:00.000Z");

const jwks = {};
let voltaKey;

before(async () => {
  for (const shop of SHOPS) {
    const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
    const { kty, crv, x } = await crypto.subtle.exportKey("jwk", pair.publicKey);
    // Both shops use the same key id. Only the key is different.
    jwks[shop] = { keys: [{ kid: "k1", kty, crv, x }] };
    if (shop === VOLTA) voltaKey = await crypto.subtle.exportKey("jwk", pair.privateKey);
  }
});

function statement(changes = {}) {
  return {
    v: 1,
    kind: "offer",
    ref: "7KQ2MXRA",
    shop: VOLTA,
    item: { id: "halo-h3", title: "Halo H3" },
    price: { amount_minor: 14900, currency: "EUR" },
    city: "Kyiv",
    delivery_date: "2026-12-03",
    issued_at: "2026-12-01T10:00:00.000Z",
    expires_at: "2026-12-01T10:30:00.000Z",
    alternative: null,
    ...changes,
  };
}

const sign = (changes) => signStatement(statement(changes), voltaKey, "k1");
const check = (envelope, now = NOW) =>
  checkOffer({ kind: "envelope", envelope }, { readKeys: async (shop) => jwks[shop] ?? null, now });
const kinds = (list) => list.map((forgery) => forgery.kind);

test("each forgery changes one field of a copy and keeps the signature and the original", async () => {
  const envelope = await sign();
  const copy = structuredClone(envelope);
  const list = forgeries(envelope, { shops: SHOPS, now: NOW });
  assert.deepEqual(kinds(list), ["price", "delivery", "shop", "expiry"]);
  assert.deepEqual(envelope, copy);
  const fields = { price: "price", delivery: "delivery_date", shop: "shop", expiry: "expires_at" };
  for (const forgery of list) {
    const field = fields[forgery.kind];
    assert.equal(forgery.envelope.signature, envelope.signature);
    assert.equal(forgery.envelope.kid, envelope.kid);
    assert.deepEqual({ ...forgery.envelope.statement, [field]: envelope.statement[field] }, envelope.statement);
    assert.deepEqual(forgery.from, envelope.statement[field]);
    assert.deepEqual(forgery.to, forgery.envelope.statement[field]);
  }
  const to = Object.fromEntries(list.map((forgery) => [forgery.kind, forgery.to]));
  assert.deepEqual(to.price, { amount_minor: 100, currency: "EUR" });
  assert.equal(to.delivery, "2026-12-02");
  assert.equal(to.shop, NORTHBEAM);
  assert.equal(to.expiry, "2026-12-02T10:30:00.000Z");
});

test("the check refuses each forgery of a valid offer and confirms the original", async () => {
  const envelope = await sign();
  assert.equal((await check(envelope)).state, "confirmed");
  const list = forgeries(envelope, { shops: SHOPS, now: NOW });
  assert.equal(list.length, 4);
  for (const forgery of list) {
    const result = await check(forgery.envelope);
    assert.deepEqual([forgery.kind, result.state, result.reason], [forgery.kind, "unconfirmed", "bad_signature"]);
  }
});

test("a longer time limit does not bring back an offer that expired", async () => {
  const envelope = await sign();
  const later = new Date("2026-12-20T10:00:00.000Z");
  assert.equal((await check(envelope, later)).reason, "expired");
  const expiry = forgeries(envelope, { shops: SHOPS, now: later }).find((forgery) => forgery.kind === "expiry");
  assert.equal(expiry.to, "2026-12-21T10:00:00.000Z");
  assert.equal((await check(expiry.envelope, later)).reason, "bad_signature");
});

test("an out-of-stock answer has no price and no date to forge", async () => {
  const envelope = await sign({ kind: "out_of_stock", price: null, delivery_date: null });
  const list = forgeries(envelope, { shops: SHOPS, now: NOW });
  assert.deepEqual(kinds(list), ["shop", "expiry"]);
  for (const forgery of list) assert.equal((await check(forgery.envelope)).reason, "bad_signature");
});

test("the new shop is always one of the given shops, and never the shop of the offer", async () => {
  const shopOf = (envelope, shops) => forgeries(envelope, { shops, now: NOW }).find((forgery) => forgery.kind === "shop")?.to;
  assert.equal(shopOf({ statement: statement({ shop: NORTHBEAM }), signature: "s", kid: "k1" }, SHOPS), VOLTA);
  assert.equal(shopOf({ statement: statement({ shop: "https://shop.example" }), signature: "s", kid: "k1" }, SHOPS), VOLTA);
  assert.equal(shopOf(await sign(), [VOLTA]), undefined);
});

test("no forgery is equal to the original, and a forged price is always lower", async () => {
  const day = 86_400_000;
  await fc.assert(
    fc.property(
      fc.integer({ min: 1, max: Number.MAX_SAFE_INTEGER }),
      fc.integer({ min: 0, max: 40_000 }),
      fc.constantFrom(...SHOPS, "https://shop.example"),
      fc.integer({ min: -400 * day, max: 400 * day }),
      (amount, days, shop, shift) => {
        const envelope = {
          statement: statement({
            shop,
            price: { amount_minor: amount, currency: "EUR" },
            delivery_date: new Date(Date.UTC(2000, 0, 1) + days * day).toISOString().slice(0, 10),
          }),
          signature: "s",
          kid: "k1",
        };
        const list = forgeries(envelope, { shops: SHOPS, now: new Date(NOW.getTime() + shift) });
        const original = canonicalJson(envelope.statement);
        for (const forgery of list) {
          assert.notEqual(canonicalJson(forgery.envelope.statement), original);
          if (forgery.kind === "price") assert.ok(forgery.to.amount_minor > 0 && forgery.to.amount_minor < amount);
          if (forgery.kind === "delivery") assert.ok(forgery.to < forgery.from);
          if (forgery.kind === "expiry") assert.ok(forgery.to > forgery.from);
        }
        // A price of one cent cannot go down.
        assert.equal(kinds(list).includes("price"), amount > 1);
      },
    ),
  );
});

test("a forgery keeps only the three parts of a signed offer", async () => {
  // A shop answers through a message, so an envelope can carry a value that JSON cannot hold.
  const envelope = { ...(await sign()), extra: 1n };
  for (const forgery of forgeries(envelope, { shops: SHOPS, now: NOW })) {
    assert.deepEqual(Object.keys(forgery.envelope).sort(), ["kid", "signature", "statement"]);
    assert.doesNotThrow(() => JSON.stringify(forgery.envelope));
  }
});

test("the first day of the calendar has no day before it", async () => {
  const envelope = await sign({ delivery_date: "0000-01-01" });
  assert.deepEqual(kinds(forgeries(envelope, { shops: SHOPS, now: NOW })), ["price", "shop", "expiry"]);
});
