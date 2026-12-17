import assert from "node:assert/strict";
import { before, test } from "node:test";
import * as fc from "fast-check";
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
    const envelope = await signed(offerStatement({ v }));
    assert.deepEqual(await check(envelope), { state: "unconfirmed", reason: "bad_signature" }, `v ${v}`);
  }
});

test("a signed statement with an unknown kind gives unconfirmed", async () => {
  for (const kind of ["reservation", "OFFER", "", null]) {
    const envelope = await signed(offerStatement({ kind }));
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
    const envelope = await signed(offerStatement(changes));
    assert.deepEqual(await check(envelope), { state: "unconfirmed", reason: "bad_signature" }, JSON.stringify(changes));
  }
});

test("a signed out_of_stock statement with a price or a date gives unconfirmed", async () => {
  for (const changes of [{ price: { amount_minor: 18900, currency: "EUR" } }, { delivery_date: "2026-12-04" }, { alternative: { id: "sx-100" } }]) {
    const envelope = await signed(outOfStockStatement(changes));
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
