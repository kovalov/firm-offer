import assert from "node:assert/strict";
import { before, test } from "node:test";
import * as fc from "fast-check";
import { canonicalJson } from "../../shared/canonical-json.js";
import { signStatement, verifyEnvelope } from "../../shared/offer.js";

const SHOP = "https://voltaudio-shop.pages.dev";
const OTHER_SHOP = "https://northbeam-electronics.pages.dev";
const NOW = new Date("2026-12-01T10:05:00.000Z");

async function makeKeyPair(kid) {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const privateJwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  const publicJwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  return { privateJwk, publicJwk: { kid, kty: publicJwk.kty, crv: publicJwk.crv, x: publicJwk.x } };
}

function offerStatement(changes = {}) {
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
    ...changes,
  };
}

function outOfStockStatement(changes = {}) {
  return offerStatement({
    kind: "out_of_stock",
    price: null,
    delivery_date: null,
    alternative: { id: "sx-100", title: "Sonar SX-100" },
    ...changes,
  });
}

let k1;
let k2;
let keys;

before(async () => {
  k1 = await makeKeyPair("k1");
  k2 = await makeKeyPair("k1");
  keys = { keys: [k1.publicJwk] };
});

function check(envelope, options = {}) {
  return verifyEnvelope(envelope, { expectedShop: SHOP, keys, now: NOW, ...options });
}

async function signed(statement) {
  return signStatement(statement, k1.privateJwk, "k1");
}

function base64url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * Sign any value, also one that breaks the contract. signStatement refuses such values.
 */
async function signedRaw(statement, privateJwk = k1.privateJwk, kid = "k1") {
  const key = await crypto.subtle.importKey("jwk", privateJwk, { name: "Ed25519" }, false, ["sign"]);
  const signature = await crypto.subtle.sign({ name: "Ed25519" }, key, new TextEncoder().encode(canonicalJson(statement)));
  return { statement, signature: base64url(new Uint8Array(signature)), kid };
}

test("signStatement returns the statement, a base64url signature and the kid", async () => {
  const statement = offerStatement();
  const envelope = await signed(statement);
  assert.deepEqual(Object.keys(envelope).sort(), ["kid", "signature", "statement"]);
  assert.deepEqual(envelope.statement, statement);
  assert.equal(envelope.kid, "k1");
  assert.match(envelope.signature, /^[A-Za-z0-9_-]{86}$/);
});

test("valid offer gives confirmed", async () => {
  const statement = offerStatement();
  const result = await check(await signed(statement));
  assert.deepEqual(result, { state: "confirmed", statement });
});

test("valid offer stays confirmed after JSON transport", async () => {
  const envelope = JSON.parse(JSON.stringify(await signed(offerStatement())));
  assert.equal((await check(envelope)).state, "confirmed");
});

test("valid out_of_stock gives out_of_stock", async () => {
  const statement = outOfStockStatement();
  const result = await check(await signed(statement));
  assert.deepEqual(result, { state: "out_of_stock", statement });
});

test("valid out_of_stock without an alternative gives out_of_stock", async () => {
  const result = await check(await signed(outOfStockStatement({ alternative: null })));
  assert.equal(result.state, "out_of_stock");
});

test("changed price gives unconfirmed with bad_signature", async () => {
  const envelope = await signed(offerStatement());
  envelope.statement.price.amount_minor = 9900;
  assert.deepEqual(await check(envelope), { state: "unconfirmed", reason: "bad_signature" });
});

test("an added or a removed statement field gives bad_signature", async () => {
  const added = await signed(offerStatement());
  added.statement.note = "x";
  assert.deepEqual(await check(added), { state: "unconfirmed", reason: "bad_signature" });

  const removed = await signed(offerStatement());
  delete removed.statement.city;
  assert.deepEqual(await check(removed), { state: "unconfirmed", reason: "bad_signature" });
});

test("a signature from another key with the same kid gives bad_signature", async () => {
  const envelope = await signStatement(offerStatement(), k2.privateJwk, "k1");
  assert.deepEqual(await check(envelope), { state: "unconfirmed", reason: "bad_signature" });
});

/**
 * List the paths of all leaf values in a statement. null and arrays count as leaves.
 */
function leafPaths(value, prefix = []) {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    return Object.keys(value).flatMap((key) => leafPaths(value[key], [...prefix, key]));
  }
  return [prefix];
}

function getPath(value, path) {
  return path.reduce((node, key) => node[key], value);
}

function setPath(value, path, leaf) {
  const copy = structuredClone(value);
  const parent = path.slice(0, -1).reduce((node, key) => node[key], copy);
  parent[path.at(-1)] = leaf;
  return copy;
}

test("property: a change to any leaf field of a signed statement gives bad_signature", async () => {
  const statements = [offerStatement(), outOfStockStatement()];
  const envelopes = await Promise.all(statements.map(signed));
  const cases = envelopes.flatMap((envelope) => leafPaths(envelope.statement).map((path) => ({ envelope, path })));

  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom(...cases),
      fc.jsonValue(),
      async ({ envelope, path }, replacement) => {
        // Only a change to the signed JSON text counts. For example, -0 and 0 give the same text.
        fc.pre(JSON.stringify(replacement) !== JSON.stringify(getPath(envelope.statement, path)));
        const changed = { ...envelope, statement: setPath(envelope.statement, path, replacement) };
        const result = await check(changed);
        assert.deepEqual(result, { state: "unconfirmed", reason: "bad_signature" }, `path ${path.join(".")}`);
      },
    ),
    { numRuns: 500 },
  );
});

test("expires_at in the past gives expired", async () => {
  const envelope = await signed(offerStatement({ issued_at: "2026-12-01T09:00:00.000Z", expires_at: "2026-12-01T09:30:00.000Z" }));
  assert.deepEqual(await check(envelope), { state: "unconfirmed", reason: "expired" });
});

test("expires_at equal to now gives expired", async () => {
  const envelope = await signed(offerStatement({ expires_at: NOW.toISOString() }));
  assert.deepEqual(await check(envelope), { state: "unconfirmed", reason: "expired" });
});

test("an offer that is signed for a later time gives not_yet_valid", async () => {
  const at = (minutes) => new Date(NOW.getTime() + minutes * 60_000).toISOString();
  for (const kind of [offerStatement, outOfStockStatement]) {
    const later = await signed(kind({ issued_at: at(5.01), expires_at: at(40) }));
    assert.deepEqual(await check(later), { state: "unconfirmed", reason: "not_yet_valid" });
    // The clock of the shop can be 5 minutes ahead.
    const skewed = await signed(kind({ issued_at: at(5), expires_at: at(40) }));
    assert.notEqual((await check(skewed)).state, "unconfirmed");
  }
});

test("an expired out_of_stock statement gives expired", async () => {
  const envelope = await signed(outOfStockStatement({ issued_at: "2026-12-01T09:00:00.000Z", expires_at: "2026-12-01T09:30:00.000Z" }));
  assert.deepEqual(await check(envelope), { state: "unconfirmed", reason: "expired" });
});

test("statement.shop that differs from expectedShop gives wrong_shop", async () => {
  const envelope = await signed(offerStatement({ shop: OTHER_SHOP }));
  assert.deepEqual(await check(envelope), { state: "unconfirmed", reason: "wrong_shop" });
});

test("statement.shop with a final slash gives wrong_shop", async () => {
  const envelope = await signed(offerStatement({ shop: `${SHOP}/` }));
  assert.deepEqual(await check(envelope), { state: "unconfirmed", reason: "wrong_shop" });
});

test("kid not in keys gives key_unavailable", async () => {
  const envelope = await signStatement(offerStatement(), k1.privateJwk, "k9");
  assert.deepEqual(await check(envelope), { state: "unconfirmed", reason: "key_unavailable" });
});

test("missing, empty or broken keys give key_unavailable", async () => {
  const envelope = await signed(offerStatement());
  for (const bad of [undefined, null, {}, { keys: [] }, { keys: "k1" }, { keys: [null] }, { keys: [{ ...k1.publicJwk, x: "!!" }] }, { keys: [{ ...k1.publicJwk, crv: "X25519" }] }, { keys: [{ ...k1.publicJwk, kty: "EC" }] }]) {
    assert.deepEqual(await check(envelope, { keys: bad }), { state: "unconfirmed", reason: "key_unavailable" }, JSON.stringify(bad));
  }
});

test("envelope null, missing or {found:false} gives offer_not_found", async () => {
  for (const missing of [null, undefined, { found: false }]) {
    assert.deepEqual(await check(missing), { state: "unconfirmed", reason: "offer_not_found" });
  }
});

test("malformed envelope gives bad_signature", async () => {
  const envelope = await signed(offerStatement());
  const cases = [
    { statement: envelope.statement, kid: "k1" },
    { ...envelope, signature: 42 },
    { ...envelope, signature: "" },
    { ...envelope, signature: "not base64url!" },
    { ...envelope, signature: envelope.signature.slice(0, 40) },
    { ...envelope, signature: `${envelope.signature}AA` },
    { ...envelope, statement: "text" },
    { ...envelope, statement: null },
    { ...envelope, statement: [envelope.statement] },
    { ...envelope, kid: 1 },
    "envelope",
    42,
    [envelope],
  ];
  for (const bad of cases) {
    const result = await check(bad);
    assert.equal(result.state, "unconfirmed", JSON.stringify(bad));
    assert.ok(["bad_signature", "key_unavailable"].includes(result.reason), `${JSON.stringify(bad)} gave ${result.reason}`);
  }
  assert.deepEqual(await check({ statement: envelope.statement, kid: "k1" }), { state: "unconfirmed", reason: "bad_signature" });
});

test("v !== 1 gives bad_signature", async () => {
  for (const v of [2, 0, "1", null]) {
    const envelope = await signedRaw(offerStatement({ v }));
    assert.deepEqual(await check(envelope), { state: "unconfirmed", reason: "bad_signature" }, `v ${v}`);
  }
});

test("a signed statement with an unknown kind gives unconfirmed", async () => {
  for (const kind of ["reservation", "OFFER", "", null]) {
    const envelope = await signedRaw(offerStatement({ kind }));
    assert.deepEqual(await check(envelope), { state: "unconfirmed", reason: "bad_signature" }, `kind ${kind}`);
  }
});

test("a signed offer that breaks the contract gives unconfirmed", async () => {
  const broken = [
    { price: null },
    { price: { amount_minor: 0, currency: "EUR" } },
    { price: { amount_minor: -100, currency: "EUR" } },
    { price: { amount_minor: 189.5, currency: "EUR" } },
    { price: { amount_minor: "18900", currency: "EUR" } },
    { price: { amount_minor: 18900, currency: "" } },
    { delivery_date: null },
    { delivery_date: "04.12.2026" },
    { delivery_date: "2026-02-30" },
    { item: null },
    { item: { id: "sx-200" } },
    { item: { id: "", title: "Sonar SX-200" } },
    { ref: "7KQ2MXR0" },
    { city: "" },
    { issued_at: "yesterday" },
    { expires_at: "soon" },
    { expires_at: "2026-12-01T09:59:00.000Z" },
    { alternative: "sx-100" },
  ];
  for (const changes of broken) {
    const envelope = await signedRaw(offerStatement(changes));
    assert.deepEqual(await check(envelope), { state: "unconfirmed", reason: "bad_signature" }, JSON.stringify(changes));
  }
});

test("a signed out_of_stock statement with a price or a date gives unconfirmed", async () => {
  for (const changes of [{ price: { amount_minor: 18900, currency: "EUR" } }, { delivery_date: "2026-12-04" }, { alternative: { id: "sx-100" } }]) {
    const envelope = await signedRaw(outOfStockStatement(changes));
    assert.deepEqual(await check(envelope), { state: "unconfirmed", reason: "bad_signature" }, JSON.stringify(changes));
  }
});

test("an invalid now or expectedShop gives unconfirmed", async () => {
  const envelope = await signed(offerStatement());
  assert.equal((await check(envelope, { now: new Date("x") })).state, "unconfirmed");
  assert.equal((await check(envelope, { now: undefined })).state, "unconfirmed");
  assert.equal((await check(envelope, { expectedShop: undefined })).state, "unconfirmed");
});

test("property: any input that is not a signed envelope gives unconfirmed and never throws", async () => {
  await fc.assert(
    fc.asyncProperty(fc.anything(), async (value) => {
      const result = await check(value);
      assert.equal(result.state, "unconfirmed");
      assert.equal(typeof result.reason, "string");
    }),
    { numRuns: 500 },
  );
});

const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const textArbitrary = fc.string({ minLength: 1, maxLength: 20 }).filter((text) => text.trim() !== "");
const refArbitrary = fc.array(fc.constantFrom(...ALPHABET), { minLength: 8, maxLength: 8 }).map((chars) => chars.join(""));
const dateArbitrary = fc.date({ min: new Date("2026-12-02T00:00:00Z"), max: new Date("2027-12-31T00:00:00Z"), noInvalidDate: true });
const itemArbitrary = fc.record({ id: textArbitrary, title: textArbitrary });

/**
 * For each field, a generator of other values that still follow the contract.
 * A change to such a value must fail at the signature, not at the shape check.
 */
const VALID_CHANGES = {
  offer: {
    ref: refArbitrary,
    shop: fc.constant(OTHER_SHOP),
    "item.id": textArbitrary,
    "item.title": textArbitrary,
    "price.amount_minor": fc.integer({ min: 1, max: 10_000_000 }),
    "price.currency": fc.constantFrom("USD", "UAH", "PLN", "GBP"),
    city: textArbitrary,
    delivery_date: dateArbitrary.map((date) => date.toISOString().slice(0, 10)),
    issued_at: fc.date({ min: new Date("2026-11-01T00:00:00Z"), max: new Date("2026-12-01T10:04:00Z"), noInvalidDate: true }).map((date) => date.toISOString()),
    expires_at: dateArbitrary.map((date) => date.toISOString()),
    alternative: itemArbitrary,
  },
  out_of_stock: {
    ref: refArbitrary,
    shop: fc.constant(OTHER_SHOP),
    "item.id": textArbitrary,
    city: textArbitrary,
    expires_at: dateArbitrary.map((date) => date.toISOString()),
    "alternative.title": textArbitrary,
  },
};

test("property: a valid change to any signed field gives bad_signature", async () => {
  const sources = { offer: offerStatement(), out_of_stock: outOfStockStatement() };
  const envelopes = { offer: await signed(sources.offer), out_of_stock: await signed(sources.out_of_stock) };
  const cases = Object.entries(VALID_CHANGES).flatMap(([kind, fields]) =>
    Object.entries(fields).map(([path, arbitrary]) => fc.tuple(fc.constant(kind), fc.constant(path.split(".")), arbitrary)),
  );

  await fc.assert(
    fc.asyncProperty(fc.oneof(...cases), async ([kind, path, replacement]) => {
      const envelope = envelopes[kind];
      fc.pre(JSON.stringify(replacement) !== JSON.stringify(getPath(envelope.statement, path)));
      const statement = setPath(envelope.statement, path, replacement);
      const options = { expectedShop: statement.shop };
      // The changed statement follows the contract: signed again, it passes.
      assert.equal((await check(await signed(statement), options)).state, kind === "offer" ? "confirmed" : "out_of_stock");
      // With the old signature, it fails at the signature.
      const result = await check({ ...envelope, statement }, options);
      assert.deepEqual(result, { state: "unconfirmed", reason: "bad_signature" }, `${kind} ${path.join(".")}`);
    }),
    { numRuns: 1_000 },
  );
});

test("an expired offer with a later expires_at gives bad_signature", async () => {
  const envelope = await signed(offerStatement({ issued_at: "2026-12-01T09:00:00.000Z", expires_at: "2026-12-01T09:30:00.000Z" }));
  envelope.statement = { ...envelope.statement, expires_at: "2026-12-01T11:00:00.000Z" };
  assert.deepEqual(await check(envelope), { state: "unconfirmed", reason: "bad_signature" });
});

test("a changed delivery_date or currency gives bad_signature", async () => {
  const date = await signed(offerStatement());
  date.statement = { ...date.statement, delivery_date: "2026-12-03" };
  assert.deepEqual(await check(date), { state: "unconfirmed", reason: "bad_signature" });

  const currency = await signed(offerStatement());
  currency.statement = { ...currency.statement, price: { amount_minor: 18900, currency: "USD" } };
  assert.deepEqual(await check(currency), { state: "unconfirmed", reason: "bad_signature" });
});

test("an offer of another shop changed to this shop gives bad_signature", async () => {
  const envelope = await signed(offerStatement({ shop: OTHER_SHOP }));
  envelope.statement = { ...envelope.statement, shop: SHOP };
  assert.deepEqual(await check(envelope), { state: "unconfirmed", reason: "bad_signature" });
});

test("an out_of_stock statement changed to an offer gives bad_signature", async () => {
  const envelope = await signed(outOfStockStatement());
  envelope.statement = offerStatement();
  assert.deepEqual(await check(envelope), { state: "unconfirmed", reason: "bad_signature" });
});

test("a signature with extra bits in its last character gives bad_signature", async () => {
  const envelope = await signed(offerStatement());
  // 64 bytes give 86 characters. The last character holds 2 bits of data and 4 bits that must be zero.
  const last = envelope.signature.at(-1);
  const index = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_".indexOf(last);
  const changed = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"[index + 1];
  assert.deepEqual(await check({ ...envelope, signature: envelope.signature.slice(0, -1) + changed }), { state: "unconfirmed", reason: "bad_signature" });
});

test("a timestamp that is not a real time gives unconfirmed", async () => {
  for (const changes of [{ expires_at: "2026-12-30T24:00:00.000Z" }, { expires_at: "2027-02-30T10:00:00.000Z" }, { issued_at: "2026-11-31T10:00:00Z" }]) {
    const envelope = await signedRaw(offerStatement(changes));
    assert.deepEqual(await check(envelope), { state: "unconfirmed", reason: "bad_signature" }, JSON.stringify(changes));
  }
});

test("a timestamp without milliseconds is accepted", async () => {
  const envelope = await signed(offerStatement({ issued_at: "2026-12-01T10:00:00Z", expires_at: "2026-12-01T10:30:00Z" }));
  assert.equal((await check(envelope)).state, "confirmed");
});

test("fields from Object.prototype do not count as statement fields", async () => {
  const statement = outOfStockStatement();
  delete statement.price;
  const envelope = await signedRaw(statement);
  Object.prototype.price = null;
  try {
    assert.deepEqual(await check(envelope), { state: "unconfirmed", reason: "bad_signature" });
  } finally {
    delete Object.prototype.price;
  }
});

test("verifyEnvelope returns a copy of the checked statement", async () => {
  const envelope = await signed(offerStatement());
  const result = await check(envelope);
  envelope.statement.price.amount_minor = 1;
  assert.equal(result.statement.price.amount_minor, 18900);
});

test("signStatement refuses a statement that breaks the contract", async () => {
  for (const changes of [{ price: { amount_minor: 1998.9999999999998, currency: "EUR" } }, { kind: "reservation" }, { delivery_date: "04.12.2026" }, { v: 2 }]) {
    await assert.rejects(signed(offerStatement(changes)), TypeError, JSON.stringify(changes));
  }
});

test("check order: a changed price in an expired offer gives bad_signature, not expired", async () => {
  const envelope = await signed(offerStatement({ issued_at: "2026-12-01T09:00:00.000Z", expires_at: "2026-12-01T09:30:00.000Z" }));
  envelope.statement = { ...envelope.statement, price: { amount_minor: 100, currency: "EUR" } };
  assert.deepEqual(await check(envelope), { state: "unconfirmed", reason: "bad_signature" });
});

test("check order: a changed price in an offer of another shop gives bad_signature, not wrong_shop", async () => {
  const envelope = await signed(offerStatement({ shop: OTHER_SHOP }));
  envelope.statement = { ...envelope.statement, price: { amount_minor: 100, currency: "EUR" } };
  assert.deepEqual(await check(envelope), { state: "unconfirmed", reason: "bad_signature" });
});

// Delivery options: an offer can carry the optional signed fields set and terms.

const TERMS = ["express", "standard", "economy"];

function optionStatement(changes = {}) {
  return offerStatement({ set: "5HJ8KPQA", terms: "economy", ...changes });
}

test("OFFER_TERMS lists express, standard and economy", async () => {
  const offer = await import("../../shared/offer.js");
  assert.deepEqual(offer.OFFER_TERMS, TERMS);
});

test("an offer with set and terms verifies as confirmed and keeps both fields", async () => {
  const statement = optionStatement();
  const result = await check(await signed(statement));
  assert.equal(result.state, "confirmed");
  assert.equal(result.statement.set, "5HJ8KPQA");
  assert.equal(result.statement.terms, "economy");
});

test("set without terms, terms without set, terms fast, set abc, set on out_of_stock: signStatement throws TypeError", async () => {
  const wrong = {
    "set without terms": offerStatement({ set: "5HJ8KPQA" }),
    "terms without set": offerStatement({ terms: "economy" }),
    "terms fast": optionStatement({ terms: "fast" }),
    "set abc": optionStatement({ set: "abc" }),
    "set on out_of_stock": outOfStockStatement({ set: "5HJ8KPQA", terms: "economy" }),
    "set null": optionStatement({ set: null }),
    "terms null": optionStatement({ terms: null }),
  };
  for (const [name, statement] of Object.entries(wrong)) {
    await assert.rejects(signed(statement), TypeError, name);
  }
});

test("a signed statement with a bad terms value gives bad_signature", async () => {
  const envelope = await signed(optionStatement());
  // The raw signature is good, but the statement does not follow the contract.
  const changed = await signedRaw({ ...envelope.statement, terms: "fast" });
  assert.deepEqual(await check(changed), { state: "unconfirmed", reason: "bad_signature" });
  const outOfStock = await signedRaw(outOfStockStatement({ set: "5HJ8KPQA", terms: "economy" }));
  assert.deepEqual(await check(outOfStock), { state: "unconfirmed", reason: "bad_signature" });
});

test("property: a change to set or terms of a signed option gives bad_signature", async () => {
  await fc.assert(
    fc.asyncProperty(
      refArbitrary,
      fc.constantFrom(...TERMS),
      fc.oneof(
        refArbitrary.map((value) => ["set", value]),
        fc.constantFrom(...TERMS).map((value) => ["terms", value]),
      ),
      async (set, terms, [field, replacement]) => {
        const envelope = await signed(optionStatement({ set, terms }));
        assert.equal((await check(envelope)).state, "confirmed");
        fc.pre(envelope.statement[field] !== replacement);
        const result = await check({ ...envelope, statement: { ...envelope.statement, [field]: replacement } });
        assert.deepEqual(result, { state: "unconfirmed", reason: "bad_signature" }, `${field} ${replacement}`);
      },
    ),
    { numRuns: 300 },
  );
});

test("a statement with a lone surrogate is not signed and not confirmed", async () => {
  const statement = offerStatement({ city: "Kyiv\ud800" });
  await assert.rejects(signStatement(statement, k1.privateJwk, "k1"), TypeError);
  const envelope = { ...(await signed(offerStatement())), statement };
  assert.deepEqual(await check(envelope), { state: "unconfirmed", reason: "bad_signature" });
});
